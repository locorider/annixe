use crate::{
    domain,
    error::{Error, Result},
};
use serde::{Deserialize, Deserializer, Serialize, de::DeserializeOwned};
use serde_json::value::RawValue;
use std::collections::HashMap;

const LIMIT: usize = 1024 * 1024;
const ROWS: usize = 2000;
const SIZE: Error = Error::Invalid("Use a UTF-8 file up to 1 MiB with 1 to 2,000 postings.");
const BAD_FORMAT: Error = Error::Invalid("Choose an accounting format.");
const AMOUNT: Error =
    Error::Invalid("Enter a positive CHF amount with at most two significant decimal places.");
const SAP: Error =
    Error::Invalid("Use one SAP JournalEntries object per posting, with two balanced G/L lines.");
const BANANA: Error = Error::Invalid(
    "Use a tab-separated Banana file with Date, Doc, Description, AccountDebit, AccountCredit and Amount.",
);
const BEXIO: Error = Error::Invalid(
    "Use a bexio manual_single_entry with one untaxed CHF entry and a currency factor of 1.",
);
const CASH: Error = Error::Invalid(
    "Use one CashCtrl form per line with dateAdded, reference, title, debitId, creditId and amount.",
);

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Posting {
    pub date: String,
    pub reference: String,
    pub description: String,
    pub debit: String,
    pub credit: String,
    pub amount_cents: i64,
}

fn simple(s: &str, limit: usize) -> bool {
    !s.is_empty()
        && s.trim() == s
        && s.chars().count() <= limit
        && !s.chars().any(|c| {
            c.is_control() || matches!(c, '\u{feff}' | '\u{fffd}' | '\u{2028}' | '\u{2029}')
        })
}

fn numeric(s: &str, max: u64) -> Result<u64> {
    s.parse::<u64>()
        .ok()
        .filter(|n| (1..=max).contains(n) && n.to_string() == s)
        .ok_or(Error::Invalid(
            "Map both accounts to positive numeric IDs without leading zeros.",
        ))
}

pub(super) fn validate(format: &str, p: &Posting) -> Result<()> {
    super::date(&p.date)?;
    if !(1..=9_999_999_999).contains(&p.amount_cents) {
        return Err(AMOUNT);
    }
    if p.debit == p.credit {
        return Err(Error::Invalid("Use two different accounts."));
    }
    let (reference, description, account) = match format {
        "sap" => (100, 50, 15),
        "banana" => (100, 255, 64),
        "bexio" => (80, 255, 10),
        "cashctrl" => (100, 250, 16),
        _ => return Err(BAD_FORMAT),
    };
    for (field, max) in [
        (&p.reference, reference),
        (&p.description, description),
        (&p.debit, account),
        (&p.credit, account),
    ] {
        if !simple(field, max) {
            return Err(Error::Invalid(
                "Check the reference, description and account lengths. Use one line per field without surrounding spaces.",
            ));
        }
        if format == "banana" && field.starts_with(['=', '+', '-', '@', '＝', '＋', '－', '＠'])
        {
            return Err(Error::Invalid(
                "A Banana field starts with a spreadsheet formula marker.",
            ));
        }
    }
    if format == "cashctrl" || format == "bexio" {
        let maximum = if format == "bexio" {
            i32::MAX as u64
        } else {
            9_007_199_254_740_991
        };
        numeric(&p.debit, maximum)?;
        numeric(&p.credit, maximum)?;
    }
    Ok(())
}

fn cents(value: &str) -> Result<i64> {
    // Fixed-scale exports may include extra zeroes. Never round a fraction of a centime.
    let amount = match value.split_once('.') {
        Some((whole, fraction))
            if fraction.len() > 2
                && fraction.is_ascii()
                && fraction[2..].bytes().all(|b| b == b'0') =>
        {
            &value[..whole.len() + 3]
        }
        _ => value,
    };
    domain::cents(amount).map_err(|_| AMOUNT)
}

fn decimal(value: i64) -> Result<Box<RawValue>> {
    RawValue::from_string(domain::chf(value)).map_err(|_| Error::Internal)
}

// Keep the original numeric tokens until the exact centime checks have run.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "PascalCase")]
struct SapEntry {
    reference_date: String,
    reference: String,
    memo: String,
    journal_entry_lines: [Object<SapLine>; 2],
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "PascalCase")]
struct SapLine {
    account_code: String,
    debit: Box<RawValue>,
    credit: Box<RawValue>,
}

impl SapEntry {
    fn from_row(p: &Posting) -> Result<Self> {
        let line = |code: &str, debit, credit| -> Result<_> {
            Ok(Object(SapLine {
                account_code: code.to_owned(),
                debit: decimal(debit)?,
                credit: decimal(credit)?,
            }))
        };
        Ok(Self {
            reference_date: p.date.clone(),
            reference: p.reference.clone(),
            memo: p.description.clone(),
            journal_entry_lines: [
                line(&p.debit, p.amount_cents, 0)?,
                line(&p.credit, 0, p.amount_cents)?,
            ],
        })
    }

    fn posting(self) -> Result<Posting> {
        let [Object(mut a), Object(mut b)] = self.journal_entry_lines;
        if cents(a.debit.get())? == 0 {
            std::mem::swap(&mut a, &mut b);
        }
        let amount = cents(a.debit.get())?;
        if amount == 0
            || amount != cents(b.credit.get())?
            || cents(a.credit.get())? != 0
            || cents(b.debit.get())? != 0
        {
            return Err(SAP);
        }
        Ok(Posting {
            date: self.reference_date,
            reference: self.reference,
            description: self.memo,
            debit: a.account_code,
            credit: b.account_code,
            amount_cents: amount,
        })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct BexioEntry {
    #[serde(rename = "type")]
    entry_type: String,
    date: String,
    reference_nr: String,
    entries: [Object<BexioLine>; 1],
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct BexioLine {
    debit_account_id: i32,
    credit_account_id: i32,
    description: String,
    amount: Box<RawValue>,
    currency_id: i32,
    currency_factor: Box<RawValue>,
}

fn currency(chf_id: i64) -> Result<i32> {
    i32::try_from(chf_id)
        .ok()
        .filter(|id| *id > 0)
        .ok_or(Error::Invalid(
            "Enter the CHF currency ID for the bexio company.",
        ))
}

impl BexioEntry {
    fn from_row(p: &Posting, chf_id: i64) -> Result<Self> {
        Ok(Self {
            entry_type: "manual_single_entry".into(),
            date: p.date.clone(),
            reference_nr: p.reference.clone(),
            entries: [Object(BexioLine {
                debit_account_id: p.debit.parse().map_err(|_| BEXIO)?,
                credit_account_id: p.credit.parse().map_err(|_| BEXIO)?,
                description: p.description.clone(),
                amount: decimal(p.amount_cents)?,
                currency_id: currency(chf_id)?,
                currency_factor: RawValue::from_string("1".into()).map_err(|_| Error::Internal)?,
            })],
        })
    }

    fn posting(self, chf_id: i64) -> Result<Posting> {
        let [Object(line)] = self.entries;
        if self.entry_type != "manual_single_entry"
            || line.currency_id != currency(chf_id)?
            || cents(line.currency_factor.get())? != 100
        {
            return Err(BEXIO);
        }
        Ok(Posting {
            date: self.date,
            reference: self.reference_nr,
            description: line.description,
            debit: line.debit_account_id.to_string(),
            credit: line.credit_account_id.to_string(),
            amount_cents: cents(line.amount.get())?,
        })
    }
}

#[derive(Serialize)]
#[serde(transparent)]
struct Object<T>(T);

impl<'de, T: DeserializeOwned> Deserialize<'de> for Object<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        let raw = <&RawValue>::deserialize(d)?;
        // Serde also accepts positional arrays for structs. Both APIs require named fields.
        if !raw.get().starts_with('{') {
            return Err(serde::de::Error::custom("Expected a JSON object"));
        }
        serde_json::from_str(raw.get())
            .map(Self)
            .map_err(serde::de::Error::custom)
    }
}

fn objects<T: DeserializeOwned>(text: &str, error: Error) -> Result<Vec<T>> {
    let parsed = if text.trim_start().starts_with('[') {
        serde_json::from_str::<Vec<Object<T>>>(text)
    } else {
        serde_json::from_str::<Object<T>>(text).map(|o| vec![o])
    }
    .map_err(|_| error)?;
    Ok(parsed.into_iter().map(|o| o.0).collect())
}

fn json_bodies<T: Serialize>(rows: Vec<T>) -> Result<String> {
    match rows.as_slice() {
        [one] => serde_json::to_string(one),
        many => serde_json::to_string(many),
    }
    .map_err(|_| Error::Internal)
}

const COLUMNS: [&str; 6] = [
    "Date",
    "Doc",
    "Description",
    "AccountDebit",
    "AccountCredit",
    "Amount",
];

fn banana(text: &str) -> Result<Vec<Posting>> {
    let mut lines = text.lines();
    let header = lines.next().ok_or(BANANA)?.split('\t').collect::<Vec<_>>();
    if header.len() != COLUMNS.len() {
        return Err(BANANA);
    }
    let mut order = [0; 6];
    for (i, key) in COLUMNS.iter().enumerate() {
        order[i] = header.iter().position(|name| name == key).ok_or(BANANA)?;
    }
    lines
        .map(|line| {
            let cells = line.split('\t').collect::<Vec<_>>();
            if cells.len() != COLUMNS.len() {
                return Err(BANANA);
            }
            let [date, reference, description, debit, credit, amount] = order.map(|i| cells[i]);
            Ok(Posting {
                date: date.into(),
                reference: reference.into(),
                description: description.into(),
                debit: debit.into(),
                credit: credit.into(),
                amount_cents: cents(amount)?,
            })
        })
        .collect()
}

fn banana_text(rows: &[Posting]) -> String {
    let mut output = COLUMNS.join("\t");
    output.push('\n');
    for p in rows {
        output.push_str(
            &[
                p.date.as_str(),
                &p.reference,
                &p.description,
                &p.debit,
                &p.credit,
                &domain::chf(p.amount_cents),
            ]
            .join("\t"),
        );
        output.push('\n');
    }
    output
}

fn cashctrl(line: &str) -> Result<Posting> {
    let fields = line.split('&');
    if fields.clone().count() != 6
        || !line.bytes().all(|b| b.is_ascii_graphic())
        || fields.clone().any(|item| !item.contains('='))
        || line
            .split('%')
            .skip(1)
            .any(|s| s.len() < 2 || !s.as_bytes()[..2].iter().all(u8::is_ascii_hexdigit))
    {
        return Err(CASH);
    }
    let mut map = form_urlencoded::parse(line.as_bytes()).collect::<HashMap<_, _>>();
    let mut take = |key: &str| map.remove(key).map(|s| s.into_owned()).ok_or(CASH);
    Ok(Posting {
        date: take("dateAdded")?,
        reference: take("reference")?,
        description: take("title")?,
        debit: take("debitId")?,
        credit: take("creditId")?,
        amount_cents: cents(&take("amount")?)?,
    })
}

fn form(p: &Posting) -> String {
    form_urlencoded::Serializer::new(String::new())
        .append_pair("dateAdded", &p.date)
        .append_pair("reference", &p.reference)
        .append_pair("title", &p.description)
        .append_pair("debitId", &p.debit)
        .append_pair("creditId", &p.credit)
        .append_pair("amount", &domain::chf(p.amount_cents))
        .finish()
}

pub(super) fn read(format: &str, text: &str, chf_id: i64) -> Result<Vec<Posting>> {
    if text.len() > LIMIT {
        return Err(SIZE);
    }
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let rows = match format {
        "sap" => objects::<SapEntry>(text, SAP)?
            .into_iter()
            .map(SapEntry::posting)
            .collect::<Result<Vec<_>>>()?,
        "bexio" => objects::<BexioEntry>(text, BEXIO)?
            .into_iter()
            .map(|r| r.posting(chf_id))
            .collect::<Result<Vec<_>>>()?,
        "banana" => banana(text)?,
        "cashctrl" => text.lines().map(cashctrl).collect::<Result<Vec<_>>>()?,
        _ => return Err(BAD_FORMAT),
    };
    if !(1..=ROWS).contains(&rows.len()) {
        return Err(SIZE);
    }
    for row in &rows {
        validate(format, row)?;
    }
    Ok(rows)
}

pub(super) fn write(format: &str, rows: &[Posting], chf_id: i64) -> Result<String> {
    if !(1..=ROWS).contains(&rows.len()) {
        return Err(SIZE);
    }
    for row in rows {
        validate(format, row)?;
    }
    let text = match format {
        "sap" => json_bodies(
            rows.iter()
                .map(SapEntry::from_row)
                .collect::<Result<Vec<_>>>()?,
        )?,
        "bexio" => json_bodies(
            rows.iter()
                .map(|p| BexioEntry::from_row(p, chf_id))
                .collect::<Result<Vec<_>>>()?,
        )?,
        "banana" => banana_text(rows),
        "cashctrl" => rows.iter().map(form).collect::<Vec<_>>().join("\n"),
        _ => return Err(BAD_FORMAT),
    };
    if text.len() > LIMIT {
        return Err(SIZE);
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAP_BODY: &str = r#"{"ReferenceDate":"2026-12-01","Reference":"T-1","Memo":"Monthly rent","JournalEntryLines":[{"AccountCode":"139","Credit":1350.50,"Debit":0},{"AccountCode":"77","Debit":1350.500000,"Credit":0}]}"#;
    const BEXIO_BODY: &str = r#"{"type":"manual_single_entry","date":"2026-12-01","reference_nr":"T-1","entries":[{"debit_account_id":77,"credit_account_id":139,"description":"Monthly rent","amount":1350.50,"currency_id":9,"currency_factor":1}]}"#;
    const BANANA_FILE: &str = "Date\tDoc\tDescription\tAccountDebit\tAccountCredit\tAmount\n2026-12-01\tT-1\tMonthly rent\t77\t139\t1350.50\n";
    const CASH_FORM: &str = "dateAdded=2026-12-01&reference=T-1&title=Monthly+rent&debitId=77&creditId=139&amount=1350.50";
    const FORMATS: [(&str, &str); 4] = [
        ("sap", SAP_BODY),
        ("banana", BANANA_FILE),
        ("bexio", BEXIO_BODY),
        ("cashctrl", CASH_FORM),
    ];

    fn example() -> Posting {
        Posting {
            date: "2026-12-01".into(),
            reference: "T-1".into(),
            description: "Monthly rent".into(),
            debit: "77".into(),
            credit: "139".into(),
            amount_cents: 135050,
        }
    }

    #[test]
    fn vendor_shaped_records_agree_on_direction_and_amount() {
        for (id, source) in FORMATS {
            assert_eq!(read(id, source, 9).unwrap(), [example()]);
            let encoded = write(id, &[example()], 9).unwrap();
            if id == "sap" {
                let doc: serde_json::Value = serde_json::from_str(&encoded).unwrap();
                assert_eq!(doc["JournalEntryLines"][0]["AccountCode"], "77");
                assert_eq!(doc["JournalEntryLines"][0]["Debit"], 1350.5);
                assert_eq!(doc["JournalEntryLines"][1]["Credit"], 1350.5);
            } else {
                assert_eq!(encoded, source);
            }
        }
    }

    #[test]
    fn multiple_entries_keep_order_and_exact_currency_and_text() {
        let mut second = example();
        second.description = "Rücklage + 10% & Aufzug = 1".into();
        second.amount_cents = 9_999_999_999;
        second.reference = "T-2".into();
        let mut first = example();
        first.amount_cents = 1;
        let records = [first, second];
        for (id, _) in FORMATS {
            let output = write(id, &records, 9).unwrap();
            if matches!(id, "sap" | "bexio") {
                assert!(output.starts_with('['));
            }
            assert!(output.contains("99999999.99"));
            assert_eq!(
                read(id, &format!("\u{feff}{}", output.replace('\n', "\r\n")), 9).unwrap(),
                records
            );
        }
    }

    #[test]
    fn rejects_inexact_values_and_invalid_dates_in_all_formats() {
        for (id, source) in FORMATS {
            for value in [
                "0",
                "-5",
                "1.001",
                "1e1",
                "123456789.00",
                "19.000000000000000000001",
                "1,23",
                "\"12.50\"",
            ] {
                assert!(
                    read(id, &source.replace("1350.50", value), 9).is_err(),
                    "{id} {value}"
                );
            }
            assert!(read(id, &source.replace("2026-12-01", "2026-02-29"), 9).is_err());
        }
    }

    #[test]
    fn sap_rejects_unbalanced_or_non_ledger_activity() {
        for value in [
            SAP_BODY.replacen("1350.50", "1350.49", 1),
            SAP_BODY.replace("\"Credit\":0", "\"Credit\":27"),
            SAP_BODY.replace("\"139\"", "\"77\""),
            SAP_BODY.replace("]}", r#",{"AccountCode":"900","Credit":0,"Debit":0}]}"#),
            SAP_BODY.replace("\"Debit\":0", "\"Debit\":1,\"Debit\":0"),
            SAP_BODY.replace("\"Debit\":0", "\"Debit\":0,\"FCCurrency\":\"EUR\""),
            SAP_BODY.replace("\"Debit\":0", "\"Debit\":0,\"TaxCode\":\"T\""),
            SAP_BODY.replace("\"Memo\"", "\"Memo\":\"First\",\"Memo\""),
        ] {
            assert!(read("sap", &value, 0).is_err());
        }
        let mut one = example();
        one.debit = "_SYS00000000019".into();
        assert!(write("sap", &[one.clone()], 0).is_ok());
        one.description = "x".repeat(51);
        assert!(write("sap", &[one], 0).is_err());
    }

    #[test]
    fn bexio_requires_explicit_currency_and_a_simple_untaxed_booking() {
        for id in [-1, 0, 1, i32::MAX as i64 + 1] {
            assert!(read("bexio", BEXIO_BODY, id).is_err());
        }
        assert!(write("bexio", &[example()], 0).is_err());
        for value in [
            BEXIO_BODY.replace("_single_", "_compound_"),
            BEXIO_BODY.replace("77", "0"),
            BEXIO_BODY.replace("77", "2147483648"),
            BEXIO_BODY.replace("77", "\"77\""),
            BEXIO_BODY.replace("\"currency_factor\":1", "\"currency_factor\":1.01"),
            BEXIO_BODY.replace("\"amount\":", "\"tax_id\":42,\"amount\":"),
            BEXIO_BODY.replace("}]}", "},{}]}"),
        ] {
            assert!(read("bexio", &value, 9).is_err());
        }
    }

    #[test]
    fn banana_columns_can_move_but_must_be_exact() {
        let text = "Doc\tDate\tAmount\tAccountCredit\tDescription\tAccountDebit\nT-1\t2026-12-01\t1350.50\t139\tMonthly rent\t77\n";
        assert_eq!(read("banana", text, 0).unwrap(), [example()]);
        for invalid in [
            text.replace("Date", "date"),
            text.replace("Date", "Doc"),
            text.replace("Doc", "VATCode\tDoc"),
            text.replace("Monthly rent", "=1+1"),
            text.replace("Monthly rent", "Two\tcolumns"),
            text.replace('\t', ";"),
        ] {
            assert!(read("banana", &invalid, 0).is_err());
        }
        let mut row = example();
        row.credit = "00139".into();
        let text = write("banana", &[row.clone()], 0).unwrap();
        assert_eq!(read("banana", &text, 0).unwrap(), [row]);
    }

    #[test]
    fn cashctrl_rejects_malformed_forms_and_additions() {
        for invalid in [
            CASH_FORM.replace("T-1", "invalid%"),
            CASH_FORM.replace("T-1", "%FF"),
            CASH_FORM.replace("T-1", "A%0D%0AB"),
            CASH_FORM.replace("77", "0077"),
            CASH_FORM.replace("debitId", "creditId"),
            format!("{CASH_FORM}&taxId=2"),
            format!("{CASH_FORM}&items=[]"),
            format!("{CASH_FORM}&currencyId=88"),
        ] {
            assert!(read("cashctrl", &invalid, 0).is_err());
        }
    }

    #[test]
    fn rejects_empty_or_oversized_batches_and_invalid_rows_atomically() {
        for (id, _) in FORMATS {
            assert!(read(id, "", 9).is_err());
            assert!(write(id, &[], 9).is_err());
            assert!(write(id, &vec![example(); ROWS + 1], 9).is_err());
            assert!(read(id, &"x".repeat(LIMIT + 1), 9).is_err());
            let mut bad = example();
            bad.description = "bad\nrow".into();
            assert!(write(id, &[example(), bad], 9).is_err());
        }
        assert!(read("banana", &format!("{BANANA_FILE}bad row"), 0).is_err());
        assert!(read("other", SAP_BODY, 0).is_err());
    }
}
