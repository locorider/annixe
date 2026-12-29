use super::{exchange::Posting, *};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

pub(super) const ACCOUNTS: [(&str, &str); 5] = [
    ("1020", "Bank"),
    ("1100", "Rent receivable"),
    ("2000", "Suppliers payable"),
    ("3200", "Rental income"),
    ("6000", "Operating costs"),
];

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Mapping {
    pub accounts: BTreeMap<String, String>,
    #[serde(default)]
    pub chf_id: i64,
    pub columns: Option<[String; 6]>,
    pub delimiter: Option<String>,
}
const BAD: Error = Error::Invalid("Map each account to a different external code.");
const CSV: Error =
    Error::Invalid("Check the six column names, separator and quoting in the CHF file.");
const SIZE: Error = Error::Invalid("Select 1 to 2,000 entries and keep the file within 1 MiB.");
fn custom(f: &str) -> bool {
    matches!(f, "psipenta" | "proalpha" | "abacus" | "csv")
}

pub(super) fn profile(saved: &BTreeMap<String, Mapping>, name: &str) -> Result<Mapping> {
    if let Some(m) = saved.get(name) {
        return Ok(m.clone());
    }
    if !matches!(name, "banana" | "sap") {
        return Err(Error::Invalid(
            "Set up the account mapping for this system first.",
        ));
    }
    Ok(Mapping {
        accounts: ACCOUNTS
            .iter()
            .map(|(a, _)| (a.to_string(), a.to_string()))
            .collect(),
        chf_id: 0,
        columns: None,
        delimiter: None,
    })
}

impl Mapping {
    pub(super) fn check(&self, format: &str) -> Result<()> {
        let known = custom(format) || matches!(format, "sap" | "banana" | "bexio" | "cashctrl");
        if !known
            || self.accounts.len() != ACCOUNTS.len()
            || self
                .accounts
                .values()
                .map(|v| v.to_lowercase())
                .collect::<BTreeSet<_>>()
                .len()
                != ACCOUNTS.len()
        {
            return Err(BAD);
        }
        if custom(format) {
            let cols = self.columns.as_ref().ok_or(CSV)?;
            if !matches!(self.delimiter.as_deref(), Some("," | ";" | "\t"))
                || cols
                    .iter()
                    .map(|n| n.to_lowercase())
                    .collect::<BTreeSet<_>>()
                    .len()
                    != 6
                || cols.iter().any(|n| {
                    n.trim() != n
                        || n.len() > 64
                        || !n.starts_with(char::is_alphanumeric)
                        || !n.chars().all(|c| c.is_alphanumeric() || " _.-".contains(c))
                })
            {
                return Err(CSV);
            }
        } else if self.columns.is_some() || self.delimiter.is_some() {
            return Err(CSV);
        }
        if format == "bexio" && !(1..=i32::MAX as i64).contains(&self.chf_id) {
            return Err(Error::Invalid("Enter the CHF currency ID from bexio."));
        }
        for (i, (acc, _)) in ACCOUNTS.iter().enumerate() {
            let sample = Posting {
                date: "2025-01-01".into(),
                reference: "Mapping".into(),
                description: "Mapping".into(),
                amount_cents: 1,
                debit: self.accounts.get(*acc).ok_or(BAD)?.clone(),
                credit: self
                    .accounts
                    .get(ACCOUNTS[(i + 1) % ACCOUNTS.len()].0)
                    .ok_or(BAD)?
                    .clone(),
            };
            exchange::validate(if custom(format) { "banana" } else { format }, &sample)?;
        }
        Ok(())
    }
    fn external(&self, acc: &str) -> Result<String> {
        self.accounts.get(acc).cloned().ok_or(BAD)
    }
    fn local(&self, acc: &str) -> Result<String> {
        self.accounts
            .iter()
            .find(|(_, v)| *v == acc)
            .map(|(k, _)| k.clone())
            .ok_or(Error::Invalid(
                "The file uses an unmapped account. Check your account codes.",
            ))
    }
    pub(super) fn write(&self, format: &str, mut rows: Vec<Posting>) -> Result<String> {
        if !(1..=2000).contains(&rows.len()) {
            return Err(SIZE);
        }
        for p in &mut rows {
            p.debit = self.external(&p.debit)?;
            p.credit = self.external(&p.credit)?;
        }
        if !custom(format) {
            return exchange::write(format, &rows, self.chf_id);
        }
        let mut w = csv::WriterBuilder::new()
            .delimiter(self.delimiter.as_ref().ok_or(CSV)?.as_bytes()[0])
            .from_writer(vec![]);
        w.write_record(self.columns.as_ref().ok_or(CSV)?)
            .map_err(|_| CSV)?;
        for p in rows {
            exchange::validate("banana", &p)?;
            w.write_record([
                p.date,
                p.reference,
                p.description,
                p.debit,
                p.credit,
                domain::chf(p.amount_cents),
            ])
            .map_err(|_| CSV)?;
        }
        let data = w.into_inner().map_err(|_| CSV)?;
        if data.len() > 1048576 {
            return Err(SIZE);
        }
        String::from_utf8(data).map_err(|_| Error::Internal)
    }
    pub(super) fn read(&self, format: &str, text: &str) -> Result<Vec<Posting>> {
        let mut rows = if !custom(format) {
            exchange::read(format, text, self.chf_id)?
        } else {
            self.read_csv(text)?
        };
        for p in &mut rows {
            p.debit = self.local(&p.debit)?;
            p.credit = self.local(&p.credit)?;
        }
        Ok(rows)
    }
    fn read_csv(&self, text: &str) -> Result<Vec<Posting>> {
        if text.len() > 1048576 {
            return Err(SIZE);
        }
        let sep = self.delimiter.as_ref().ok_or(CSV)?.as_bytes()[0];
        let text = text.trim_start_matches('\u{feff}');
        for line in text.lines() {
            let mut quoted = false;
            let mut start = true;
            let mut closed = false;
            for c in line.bytes() {
                if c == b'"' {
                    if !(start || quoted || closed) {
                        return Err(CSV);
                    }
                    quoted = !quoted;
                    closed = !quoted;
                } else if !quoted && c == sep {
                    start = true;
                    closed = false;
                    continue;
                } else if closed || c == b'\r' {
                    return Err(CSV);
                }
                start = false;
            }
            if quoted {
                return Err(CSV);
            }
        }
        let mut rdr = csv::ReaderBuilder::new()
            .delimiter(sep)
            .from_reader(text.as_bytes());
        let names = rdr.headers().map_err(|_| CSV)?;
        if names.len() != 6 {
            return Err(CSV);
        }
        let mut idx = [0; 6];
        for (i, col) in self.columns.as_ref().ok_or(CSV)?.iter().enumerate() {
            idx[i] = names.iter().position(|n| n == col).ok_or(CSV)?;
        }
        let mut out = Vec::new();
        for record in rdr.records() {
            if out.len() == 2000 {
                return Err(SIZE);
            }
            let row = record.map_err(|_| CSV)?;
            let [d, r, t, dr, cr, a] = idx.map(|i| row[i].to_string());
            let p = Posting {
                date: d,
                reference: r,
                description: t,
                debit: dr,
                credit: cr,
                amount_cents: domain::cents(&a)?,
            };
            exchange::validate("banana", &p)?;
            out.push(p);
        }
        if out.is_empty() {
            return Err(SIZE);
        }
        Ok(out)
    }
}
