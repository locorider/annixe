use super::{
    exchange::Posting,
    mapping::{ACCOUNTS, Mapping, profile},
    *,
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default, Serialize, Deserialize)]
pub struct Accounting {
    rows: Vec<Record>,
    mappings: BTreeMap<String, Mapping>,
    closed: String,
}

#[derive(Serialize, Deserialize)]
struct Record {
    id: i64,
    batch: i64,
    source: String,
    posting: Posting,
    reverses: Option<i64>,
    invoice: Option<Invoice>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Invoice {
    document_id: i64,
    contract_id: i64,
    scheduled: String,
    reason: String,
    #[serde(default)]
    expected_cents: i64,
    #[serde(default)]
    digest: String,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum AccountingInput {
    Post {
        day: String,
        reference: String,
        description: String,
        debit: String,
        credit: String,
        amount: String,
        invoice: Option<Invoice>,
    },
    Reverse {
        id: i64,
        day: String,
        reason: String,
    },
    Close {
        through: String,
    },
    Map {
        format: String,
        mapping: Mapping,
    },
    Preview {
        format: String,
        text: String,
    },
    Import {
        format: String,
        text: String,
        ticket: String,
    },
    Export {
        format: String,
        from: String,
        through: String,
    },
}

impl Accounting {
    pub(super) fn open(&self, day: &str) -> Result<()> {
        if day <= self.closed.as_str() {
            return Err(Error::Invalid("This accounting period is closed."));
        }
        Ok(())
    }
    fn validate(&self, rows: &[Posting], today: &str) -> Result<()> {
        if self.rows.len() + rows.len() > 10000 {
            return Err(Error::Invalid(
                "This property has reached the journal limit.",
            ));
        }
        let mut refs = self
            .rows
            .iter()
            .map(|r| r.posting.reference.to_lowercase())
            .collect::<BTreeSet<_>>();
        for p in rows {
            self.open(&p.date)?;
            exchange::validate("banana", p)?;
            if p.date.as_str() > today {
                return Err(Error::Invalid("Use a posting date no later than today."));
            }
            if ![&p.debit, &p.credit]
                .iter()
                .all(|a| ACCOUNTS.iter().any(|(c, _)| a.as_str() == *c))
            {
                return Err(Error::Invalid(
                    "Choose accounts from this property's chart.",
                ));
            }
            let key = p.reference.to_lowercase();
            if key.starts_with("anx-") || !refs.insert(key) {
                return Err(Error::Invalid(
                    "Duplicate or reserved reference. ANX- is reserved for ledger entries.",
                ));
            }
        }
        Ok(())
    }
    fn reversed(&self, id: i64) -> bool {
        self.rows.iter().any(|r| r.reverses == Some(id))
    }
    fn append(
        &mut self,
        rows: Vec<Posting>,
        source: String,
        reverses: Option<i64>,
        invoice: Option<Invoice>,
    ) -> i64 {
        let batch = new_id();
        let mut invoice = invoice;
        for (i, posting) in rows.into_iter().enumerate() {
            self.rows.push(Record {
                id: if i == 0 { batch } else { new_id() },
                batch,
                source: source.clone(),
                posting,
                reverses,
                invoice: invoice.take(),
            });
        }
        batch
    }
}

fn totals<'a>(rows: impl Iterator<Item = &'a Posting>) -> Value {
    let mut sums = BTreeMap::<&str, (i64, i64)>::new();
    for row in rows {
        sums.entry(&row.debit).or_default().0 += row.amount_cents;
        sums.entry(&row.credit).or_default().1 += row.amount_cents;
    }
    let balances=ACCOUNTS.iter().map(|(account,label)|{
        let (dr,cr)=sums.get(account).copied().unwrap_or_default();
        json!({"account":account,"label":label,"debit_cents":dr,"credit_cents":cr,"balance_cents":dr-cr})
    }).collect::<Vec<_>>();
    let (dr, cr) = sums.get("3200").copied().unwrap_or_default();
    let income = cr - dr;
    let (dr, cr) = sums.get("6000").copied().unwrap_or_default();
    let costs = dr - cr;
    json!({"balances":balances,"income_cents":income,"expense_cents":costs,"result_cents":income-costs})
}

pub async fn accounting(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    db.owner()?;
    let p = db.property(pid).await?;
    if !p.full {
        return Err(Error::Forbidden);
    }
    let reg = db.register(pid).await?;
    let today = OffsetDateTime::now_utc().date().to_string();
    let ledger = reg.finance.postings(&today);
    let a = reg.accounting;
    let mut body = totals(ledger.iter().chain(a.rows.iter().map(|r| &r.posting)));
    body["ledger"] = json!(ledger);
    body["rows"] = json!(a.rows);
    body["contracts"] = json!(reg.services.billable());
    body["closed"] = json!(a.closed);
    body["mappings"] = json!(a.mappings);
    body["today"] = json!(today);
    body["version"] = json!(p.version);
    db.finish("Viewed journal", Some(pid), None, Some(p.version), false)
        .await?;
    Ok(Json(body))
}

fn download_journal(
    reg: Register,
    format: String,
    from: String,
    through: String,
    today: &str,
) -> Result<Response> {
    date(&from)?;
    date(&through)?;
    if through < from || through.as_str() > today {
        return Err(Error::Invalid(
            "Choose a date range ending today or earlier.",
        ));
    }
    let map = profile(&reg.accounting.mappings, &format)?;
    let mut rows = reg.finance.postings(today);
    rows.extend(reg.accounting.rows.into_iter().map(|r| r.posting));
    rows.retain(|p| p.date >= from && p.date <= through);
    rows.sort_by(|a, b| a.date.cmp(&b.date));
    let file = map.write(&format, rows)?;
    let (ext, mime) = match format.as_str() {
        "sap" | "bexio" => ("json", "application/json"),
        "banana" | "cashctrl" => ("txt", "text/plain; charset=utf-8"),
        _ => ("csv", "text/csv; charset=utf-8"),
    };
    Ok(attachment(
        file.into_bytes(),
        format!("annixe-{format}-{from}-{through}.{ext}"),
        mime,
    ))
}

#[derive(Serialize, Deserialize)]
struct Ticket {
    digest: String,
    expires: i64,
}

pub async fn save_accounting(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    Json(cmd): Json<AccountingInput>,
) -> Result<Response> {
    use AccountingInput::*;
    let actor = access.user.subject.clone();
    let mut db = Session::begin(app, access).await?;
    db.owner()?;
    let readonly = matches!(cmd, Preview { .. } | Export { .. });
    let p = if readonly {
        let p = db.property(pid).await?;
        if !p.full {
            return Err(Error::Forbidden);
        }
        if db.revision != Some(p.version) {
            return Err(Error::Stale);
        }
        p
    } else {
        db.edit(pid).await?
    };
    let now = OffsetDateTime::now_utc();
    let today = now.date().to_string();
    let mut reg = db.register(pid).await?;
    let a = &mut reg.accounting;
    let approval = match &cmd {
        Import { ticket, .. } => Some(ticket.clone()),
        _ => None,
    };
    let (id, action) = match cmd {
        Export {
            format,
            from,
            through,
        } => {
            let file = download_journal(reg, format, from, through, &today)?;
            db.finish("Exported journal", Some(pid), None, Some(p.version), false)
                .await?;
            return Ok(file);
        }
        Map { format, mapping } => {
            mapping.check(&format)?;
            a.mappings.insert(format, mapping);
            (None, "Mapped journal accounts")
        }
        Close { through } => {
            date(&through)?;
            a.open(&through)?;
            if through > today {
                return Err(Error::Invalid(
                    "You can only close past or current periods.",
                ));
            }
            a.closed = through;
            (None, "Closed accounting period")
        }
        Reverse { id, day, reason } => {
            let r = a.rows.iter().find(|r| r.id == id).ok_or(Error::Missing)?;
            if r.reverses.is_some() || a.reversed(id) || day < r.posting.date {
                return Err(Error::Invalid(
                    "Reverse an original entry once, on or after its posting date.",
                ));
            }
            let original = &r.posting;
            let row = Posting {
                date: day,
                reference: format!("REV-{id}"),
                description: reason,
                debit: original.credit.clone(),
                credit: original.debit.clone(),
                amount_cents: original.amount_cents,
            };
            a.validate(std::slice::from_ref(&row), &today)?;
            (
                Some(a.append(vec![row], "reversal".into(), Some(id), None)),
                "Reversed journal entry",
            )
        }
        Post {
            day,
            reference,
            description,
            debit,
            credit,
            amount,
            mut invoice,
        } => {
            let row = Posting {
                date: day,
                reference,
                description,
                debit,
                credit,
                amount_cents: domain::cents(&amount)?,
            };
            a.validate(std::slice::from_ref(&row), &today)?;
            let mut action = "Posted journal entry";
            if let Some(ref mut v) = invoice {
                let doc = db
                    .documents(pid)
                    .await?
                    .into_iter()
                    .find(|d| {
                        d.evidence.id == v.document_id
                            && d.evidence.reviewed
                            && d.evidence.category == "Invoice"
                    })
                    .ok_or(Error::Invalid(
                        "Select a reviewed invoice from this property.",
                    ))?;
                v.digest = doc.digest;
                v.expected_cents = reg.services.invoice_cost(v.contract_id, &v.scheduled)?;
                if row.debit != "6000"
                    || row.credit != "2000"
                    || (v.expected_cents != row.amount_cents && v.reason.trim().is_empty())
                    || v.reason.len() > 400
                {
                    return Err(Error::Invalid(
                        "Use operating costs and suppliers payable. Explain any difference from the visit cost.",
                    ));
                }
                let reversed = a
                    .rows
                    .iter()
                    .filter_map(|r| r.reverses)
                    .collect::<BTreeSet<_>>();
                if a.rows.iter().any(|r| {
                    !reversed.contains(&r.id)
                        && r.invoice.as_ref().is_some_and(|i| {
                            i.digest == v.digest
                                || (i.contract_id == v.contract_id && i.scheduled == v.scheduled)
                        })
                }) {
                    return Err(Error::Invalid("This invoice or visit is already booked."));
                }
                action = "Booked supplier invoice";
            }
            (
                Some(a.append(vec![row], "manual".into(), None, invoice)),
                action,
            )
        }
        Preview { format, text }
        | Import {
            format,
            text,
            ticket: _,
        } => {
            let map = profile(&a.mappings, &format)?;
            let rows = map.read(&format, &text)?;
            a.validate(&rows, &today)?;
            let path = db.location(pid, "journal-preview", pid);
            let binding = serde_json::to_vec(&(actor, db.revision, &format, &text))
                .map_err(|_| Error::Internal)?;
            let digest = hex::encode(aws_lc_rs::digest::digest(
                &aws_lc_rs::digest::SHA256,
                &binding,
            ));
            if readonly {
                let ticket = hex::encode(db.app.vault.encode(
                    path,
                    &Ticket {
                        digest,
                        expires: now.unix_timestamp() + 300,
                    },
                )?);
                let data = json!({"rows":rows,"totals":totals(rows.iter()),"ticket":ticket});
                db.finish(
                    "Previewed journal import",
                    Some(pid),
                    None,
                    Some(p.version),
                    false,
                )
                .await?;
                return Ok(Json(data).into_response());
            }
            let ticket = approval.filter(|t| t.len() < 512).ok_or(Error::Stale)?;
            let proof: Ticket = db
                .app
                .vault
                .decode(path, hex::decode(ticket).map_err(|_| Error::Stale)?)
                .map_err(|_| Error::Stale)?;
            if proof.digest != digest || proof.expires <= now.unix_timestamp() {
                return Err(Error::Stale);
            }
            (Some(a.append(rows, format, None, None)), "Imported journal")
        }
    };
    db.save(pid, &reg).await?;
    db.changed(action, &p, id).await?;
    Ok(Json(json!({"id":id,"version":p.version})).into_response())
}
