use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const CATEGORIES: [&str; 9] = [
    "Lease",
    "Rent adjustment",
    "Deposit",
    "Insurance",
    "Mortgage",
    "Invoice",
    "Maintenance",
    "Handover",
    "Other",
];

const COLUMNS: [&str; 4] = [
    "unit",
    "monthly_net_chf",
    "deposit_required",
    "adjustment_required",
];
const BAD_RENT: &str = "Use a CHF amount like 1850.00 without thousands separators.";
const BAD_ROLL: &str = "Check the rent roll’s four columns and quotation marks.";
const ROW_LIMIT: &str = "Provide 1–2,000 occupied units.";
const BAD_EXPORT: &str = "Could not export the property review.";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Unit {
    pub unit: String,
    pub expected: String,
    pub dep: bool,
    pub adj: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Evidence {
    pub id: i64,
    pub category: String,
    pub unit: String,
    pub rent: String,
    pub reviewed: bool,
}

pub(crate) fn cents(value: &str) -> Result<i64, &'static str> {
    let (whole, fraction) = match value.split_once('.') {
        Some((_, "")) => return Err(BAD_RENT),
        Some(parts) => parts,
        None => (value, ""),
    };
    if !(1..=8).contains(&whole.len())
        || fraction.len() > 2
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return Err(BAD_RENT);
    }
    let francs = whole.parse::<i64>().map_err(|_| BAD_RENT)?;
    let rest = match fraction.as_bytes() {
        [] => 0,
        [a] => (a - b'0') * 10,
        [a, b] => (a - b'0') * 10 + (b - b'0'),
        _ => return Err(BAD_RENT),
    };
    Ok(francs * 100 + i64::from(rest))
}

pub(crate) fn chf(value: i64) -> String {
    let sign = if value < 0 { "-" } else { "" };
    let magnitude = value.unsigned_abs();
    format!("{sign}{}.{:02}", magnitude / 100, magnitude % 100)
}

pub fn amount(value: &str) -> Result<String, &'static str> {
    cents(value).map(chf)
}

fn required(value: &str) -> Result<bool, &'static str> {
    match value.to_ascii_lowercase().as_str() {
        "yes" => Ok(true),
        "no" => Ok(false),
        _ => Err("Use yes or no for deposit and adjustment requirements."),
    }
}

pub(crate) fn valid_unit(unit: &str) -> bool {
    let word = |c: char| c.is_alphanumeric() || c == '_';
    unit.starts_with(word)
        && unit.chars().count() <= 32
        && unit.chars().all(|c| word(c) || "./ -".contains(c))
}

pub fn parse_roll(text: &str) -> Result<Vec<Unit>, &'static str> {
    if text.chars().count() > 300_000 {
        return Err("Use a CSV of up to 300,000 characters.");
    }
    let text = text.trim().trim_start_matches('\u{feff}');
    let delimiter = if text.lines().next().is_some_and(|s| s.contains(';')) {
        b';'
    } else {
        b','
    };
    // The CSV reader can silently turn a malformed amount such as "1"00 into 100.
    for field in text.split([char::from(delimiter), '\r', '\n']) {
        if field.contains('"')
            && field
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .is_none_or(|s| s.contains('"'))
        {
            return Err(BAD_ROLL);
        }
    }
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .trim(csv::Trim::All)
        .from_reader(text.as_bytes());
    if reader
        .headers()
        .map_err(|_| BAD_ROLL)?
        .iter()
        .map(str::to_ascii_lowercase)
        .ne(COLUMNS)
    {
        return Err("Use the header unit,monthly_net_chf,deposit_required,adjustment_required.");
    }
    let mut seen = HashSet::new();
    let mut units = Vec::new();
    for record in reader.records() {
        if units.len() == 2_000 {
            return Err(ROW_LIMIT);
        }
        let row = record.map_err(|_| BAD_ROLL)?;
        let unit = row[0].to_uppercase();
        if !valid_unit(&unit) || !seen.insert(unit.clone()) {
            return Err(
                "Use unique unit codes of up to 32 characters, starting with a letter, digit or underscore.",
            );
        }
        units.push(Unit {
            unit,
            expected: amount(&row[1])?,
            dep: required(&row[2])?,
            adj: required(&row[3])?,
        });
    }
    if units.is_empty() {
        return Err(ROW_LIMIT);
    }
    Ok(units)
}

#[derive(Serialize)]
struct Check {
    category: &'static str,
    status: &'static str,
    ids: Vec<i64>,
}

fn check(category: &'static str, required: bool, docs: &[&Evidence]) -> Check {
    let status = match docs {
        [] if required => "Missing",
        [] => "N/A",
        [doc] if !doc.reviewed => "Review",
        [_] if !required => "Unexpected",
        [_] => "Checked",
        _ => "Multiple",
    };
    Check {
        category,
        status,
        ids: docs.iter().map(|d| d.id).collect(),
    }
}

pub fn reconcile(units: &[Unit], documents: &[Evidence]) -> (Vec<Value>, Vec<i64>) {
    let codes: HashSet<_> = units.iter().map(|u| u.unit.as_str()).collect();
    let mut by_unit: HashMap<&str, [Vec<&Evidence>; 3]> = HashMap::new();
    let mut unmatched = Vec::new();
    for doc in documents {
        let Some(kind) = CATEGORIES[..3].iter().position(|&c| c == doc.category) else {
            continue;
        };
        if codes.contains(doc.unit.as_str()) {
            by_unit.entry(&doc.unit).or_default()[kind].push(doc);
        } else {
            unmatched.push(doc.id);
        }
    }

    let mut rows = Vec::with_capacity(units.len());
    for unit in units {
        let docs = by_unit.remove(unit.unit.as_str()).unwrap_or_default();
        let checks = [
            check(CATEGORIES[0], true, &docs[0]),
            check(CATEGORIES[1], unit.adj, &docs[1]),
            check(CATEGORIES[2], unit.dep, &docs[2]),
        ];
        let mut issues: Vec<_> = checks
            .iter()
            .filter(|c| !matches!(c.status, "N/A" | "Checked"))
            .map(|c| format!("{} · {}", c.category, c.status))
            .collect();

        // An unexpected adjustment blocks the lease comparison until a reviewer resolves it.
        let current = usize::from(unit.adj);
        let checked = checks[current].status == "Checked";
        let source = if checked && (unit.adj || docs[1].is_empty()) {
            docs[current]
                .first()
                .and_then(|d| Some((d.id, cents(&d.rent).ok()?, cents(&unit.expected).ok()?)))
        } else {
            None
        };
        let (source_id, rent, delta, status) = match source {
            Some((id, rent, expected)) => {
                let status = if rent == expected {
                    "Match"
                } else {
                    issues.push("Rent mismatch".into());
                    "Mismatch"
                };
                (Some(id), chf(rent), chf(rent - expected), status)
            }
            None => {
                if checked && issues.is_empty() {
                    issues.push("Missing current net rent".into());
                }
                (None, String::new(), String::new(), "Unverified")
            }
        };
        rows.push(json!({
            "unit": unit.unit, "expected": unit.expected, "dep": unit.dep, "adj": unit.adj,
            "checks": checks, "rent": rent, "delta": delta, "status": status,
            "issues": issues, "source": source_id,
        }));
    }
    (rows, unmatched)
}

pub fn baseline_rows(rows: &[Value]) -> Value {
    let mut baseline = serde_json::Map::new();
    for row in rows {
        let checks = &row["checks"];
        let entry = json!({
            "expected": row["expected"], "rent": row["rent"],
            "dep": row["dep"], "adj": row["adj"], "issues": row["issues"],
            "evidence": [&checks[0]["ids"], &checks[1]["ids"], &checks[2]["ids"]],
        });
        baseline.insert(row["unit"].as_str().unwrap_or_default().to_owned(), entry);
    }
    Value::Object(baseline)
}

fn spreadsheet_text(value: &str) -> String {
    let start =
        value.trim_start_matches(|c: char| c.is_whitespace() || c.is_control() || c == '\u{feff}');
    if start.starts_with(['=', '+', '-', '@', '＝', '＋', '－', '＠']) {
        format!("'{value}")
    } else {
        value.to_owned()
    }
}

pub fn export_csv(property: &Value, kind: &str) -> Result<Vec<u8>, &'static str> {
    let rows = property["rows"].as_array().ok_or(BAD_EXPORT)?;
    let mut writer = csv::WriterBuilder::new()
        .quote_style(csv::QuoteStyle::Always)
        .terminator(csv::Terminator::CRLF)
        .from_writer(b"\xef\xbb\xbf".to_vec());
    match kind {
        "roll" => {
            writer.write_record(COLUMNS).map_err(|_| BAD_EXPORT)?;
            for row in rows {
                let flag = |name: &str| match row[name].as_bool() {
                    Some(true) => Ok("yes"),
                    Some(false) => Ok("no"),
                    None => Err(BAD_EXPORT),
                };
                writer
                    .write_record([
                        spreadsheet_text(row["unit"].as_str().ok_or(BAD_EXPORT)?).as_str(),
                        &amount(row["expected"].as_str().ok_or(BAD_EXPORT)?)?,
                        flag("dep")?,
                        flag("adj")?,
                    ])
                    .map_err(|_| BAD_EXPORT)?;
            }
        }
        "report" => {
            writer
                .write_record([
                    "property",
                    "owner",
                    "manager",
                    "unit",
                    "rent_roll_chf",
                    "reviewed_net_chf",
                    "document_minus_roll_chf",
                    "lease",
                    "adjustment",
                    "deposit",
                    "issues",
                    "document_ids",
                ])
                .map_err(|_| BAD_EXPORT)?;
            let label = |name: &str| {
                property[name]
                    .as_str()
                    .map(spreadsheet_text)
                    .ok_or(BAD_EXPORT)
            };
            let name = label("name")?;
            let owner = label("owner")?;
            let manager = label("manager")?;
            for row in rows {
                let checks = row["checks"].as_array().ok_or(BAD_EXPORT)?;
                let [lease, adjustment, deposit] = checks.as_slice() else {
                    return Err(BAD_EXPORT);
                };
                let issues = row["issues"]
                    .as_array()
                    .ok_or(BAD_EXPORT)?
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(" | ");
                let ids = checks
                    .iter()
                    .filter_map(|c| c["ids"].as_array())
                    .flatten()
                    .map(Value::to_string)
                    .collect::<Vec<_>>()
                    .join(", ");
                writer
                    .write_record([
                        name.as_str(),
                        &owner,
                        &manager,
                        &spreadsheet_text(row["unit"].as_str().ok_or(BAD_EXPORT)?),
                        row["expected"].as_str().ok_or(BAD_EXPORT)?,
                        row["rent"].as_str().ok_or(BAD_EXPORT)?,
                        row["delta"].as_str().ok_or(BAD_EXPORT)?,
                        lease["status"].as_str().ok_or(BAD_EXPORT)?,
                        adjustment["status"].as_str().ok_or(BAD_EXPORT)?,
                        deposit["status"].as_str().ok_or(BAD_EXPORT)?,
                        &issues,
                        &ids,
                    ])
                    .map_err(|_| BAD_EXPORT)?;
            }
            for id in property["unmatched"].as_array().ok_or(BAD_EXPORT)? {
                writer
                    .write_record([
                        name.as_str(),
                        &owner,
                        &manager,
                        "",
                        "",
                        "",
                        "",
                        "",
                        "",
                        "",
                        "Unmatched file",
                        &id.to_string(),
                    ])
                    .map_err(|_| BAD_EXPORT)?;
            }
        }
        _ => return Err(BAD_EXPORT),
    }
    writer.into_inner().map_err(|_| BAD_EXPORT)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = include_str!("../../samples/rent-roll.csv");

    fn roll(row: &str) -> Result<Vec<Unit>, &'static str> {
        parse_roll(&format!("{}\n{row}", COLUMNS.join(",")))
    }

    fn doc(id: i64, category: &str, rent: &str, reviewed: bool) -> Evidence {
        Evidence {
            id,
            category: category.into(),
            unit: "A-02".into(),
            rent: rent.into(),
            reviewed,
        }
    }

    #[test]
    fn amounts_preserve_cents_and_reject_ambiguous_values() {
        assert_eq!(amount("000012.3"), Ok("12.30".into()));
        assert_eq!(amount("0"), Ok("0.00".into()));
        assert_eq!(cents("99999999.99"), Ok(9_999_999_999));
        assert_eq!(chf(-1), "-0.01");
        for bad in [
            "",
            ".50",
            "1.",
            "1.333",
            "1e2",
            "1,200",
            "+90",
            "-0",
            "１",
            "100000000",
            " 1",
        ] {
            assert!(amount(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn roll_accepts_bom_and_quoted_fields_and_validates_every_row() {
        let parsed = parse_roll("\u{feff}Unit;monthly_net_chf;deposit_required;adjustment_required\r\n\"a-02\";1960; YES ;No").unwrap();
        assert_eq!(parsed, roll("A-02,1960.00,yes,no").unwrap());
        assert!(parse_roll("unit,expected,adj,dep\nA,1,no,no").is_err());
        for bad in [
            "",
            "=42,2,yes,no",
            "A,2,yes",
            "A,2,yes,no,junk",
            "A,2,yes,maybe",
            "A,2,no,no\na,3,yes,no",
            "A,2,no,\"no",
            "A,\"1\"00,yes,no",
            ",1,yes,no",
            "A,1.0.0,yes,no",
        ] {
            assert!(roll(bad).is_err(), "{bad}");
        }
        let mut bulk = (0..2000)
            .map(|i| format!("{i},1,no,no\n"))
            .collect::<String>();
        assert_eq!(roll(&bulk).unwrap().len(), 2_000);
        bulk.push_str("2000,1,no,no");
        assert!(roll(&bulk).is_err());
        assert!(roll(&" ".repeat(300_000)).is_err());
    }

    #[test]
    fn amendment_takes_precedence_and_baseline_tracks_evidence() {
        let units = parse_roll(SAMPLE).unwrap();
        let (rows, unmatched) = reconcile(
            &units,
            &[
                doc(3, "Rent adjustment", "2020", true),
                doc(2, "Deposit", "", false),
                doc(1, "Lease", "1860", true),
                Evidence {
                    unit: "X".into(),
                    ..doc(4, "Lease", "1200", true)
                },
                Evidence {
                    unit: String::new(),
                    ..doc(5, "Handover", "", true)
                },
            ],
        );
        assert_eq!(unmatched, [4]);
        assert_eq!(rows[1]["source"], 3);
        assert_eq!(rows[1]["delta"], "60.00");
        assert_eq!(
            rows[1]["issues"],
            json!(["Deposit · Review", "Rent mismatch"])
        );
        assert_eq!(
            baseline_rows(&rows)["A-02"],
            json!({
                "expected": "1960.00", "rent": "2020.00", "adj": true, "dep": true,
                "issues": ["Deposit · Review", "Rent mismatch"], "evidence": [[1],[3],[2]],
            })
        );
    }

    #[test]
    fn no_automatic_choice_between_competing_or_unreviewed_records() {
        let units = roll("A-02,1960,no,no").unwrap();
        let lease = doc(1, "Lease", "1960", true);
        assert_eq!(
            reconcile(&units, std::slice::from_ref(&lease)).0[0]["status"],
            "Match"
        );
        for (docs, issue) in [
            (vec![], "Lease · Missing"),
            (vec![doc(2, "Lease", "", true)], "Missing current net rent"),
            (vec![doc(2, "Lease", "1960", false)], "Lease · Review"),
            (
                vec![lease.clone(), doc(2, "Lease", "1960", true)],
                "Lease · Multiple",
            ),
            (
                vec![lease.clone(), doc(2, "Rent adjustment", "2000", true)],
                "Rent adjustment · Unexpected",
            ),
            (
                vec![lease.clone(), doc(2, "Rent adjustment", "2000", false)],
                "Rent adjustment · Review",
            ),
        ] {
            let (rows, _) = reconcile(&units, &docs);
            assert_eq!(rows[0]["status"], "Unverified");
            assert!(rows[0]["source"].is_null());
            assert_eq!(rows[0]["issues"], json!([issue]));
        }
        let required = roll("A-02,1960,no,yes").unwrap();
        assert_eq!(
            reconcile(&required, &[lease]).0[0]["issues"],
            json!(["Rent adjustment · Missing"])
        );
    }

    #[test]
    fn csv_round_trips_and_neutralises_spreadsheet_formulas_without_changing_deltas() {
        let units = roll("A-02,1960,no,no").unwrap();
        let (rows, _) = reconcile(&units, &[doc(1, "Lease", "1959.99", true)]);
        let property = json!({
            "name": "=1+1", "owner": "  ＠formula", "manager": "Manager, AG",
            "rows": rows, "unmatched": [42], "docs": [{"pages": ["Private"]}],
        });
        let bytes = export_csv(&property, "roll").unwrap();
        assert_eq!(
            parse_roll(std::str::from_utf8(&bytes).unwrap()).unwrap(),
            units
        );
        let report = export_csv(&property, "report").unwrap();
        assert!(report.starts_with(b"\xef\xbb\xbf"));
        assert!(!std::str::from_utf8(&report).unwrap().contains("Private"));
        let mut reader = csv::Reader::from_reader(report.as_slice());
        let records: Vec<_> = reader.records().collect::<Result<_, _>>().unwrap();
        assert_eq!(&records[0][0], "'=1+1");
        assert_eq!(&records[0][1], "'  ＠formula");
        assert_eq!(&records[0][2], "Manager, AG");
        assert_eq!(&records[0][6], "-0.01");
        assert_eq!(&records[1][11], "42");
        assert!(export_csv(&property, "other").is_err());
    }
}
