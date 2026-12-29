use super::*;
use serde::Serialize;
use std::collections::HashSet;
use time::Duration;

#[derive(Default, Serialize, Deserialize)]
pub struct Services {
    suppliers: Vec<Supplier>,
    contracts: Vec<Contract>,
}

#[derive(Serialize, Deserialize)]
struct Supplier {
    id: i64,
    name: String,
    category: String,
    contact: String,
    phone: String,
    email: String,
}

#[derive(Serialize, Deserialize)]
struct Contract {
    id: i64,
    title: String,
    supplier_id: i64,
    interval: String,
    anchor: u8,
    cost: String,
    next: String,
    renewal: String,
    document_id: Option<i64>,
    visits: Vec<Visit>,
}

#[derive(Serialize, Deserialize)]
struct Visit {
    date: String,
    scheduled: String,
    supplier: String,
    cost: String,
    note: String,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum ServiceInput {
    Supplier {
        id: Option<i64>,
        name: String,
        category: String,
        contact: String,
        email: String,
        phone: String,
    },
    Contract {
        id: Option<i64>,
        supplier_id: i64,
        title: String,
        interval: String,
        cost: String,
        renewal: String,
        next: String,
        document_id: Option<i64>,
    },
    Complete {
        id: i64,
        date: String,
        note: String,
    },
    RemoveSupplier {
        id: i64,
    },
    RemoveContract {
        id: i64,
    },
}

pub async fn services(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    db.owner()?;
    let property = db.property(pid).await?;
    if !property.full {
        return Err(Error::Forbidden);
    }
    let mut directory = db.register(pid).await?.services;
    let docs: HashSet<_> = db
        .documents(pid)
        .await?
        .into_iter()
        .map(|d| d.evidence.id)
        .collect();
    let today = OffsetDateTime::now_utc().date();
    let through = (today + Duration::days(30)).to_string();
    let mut due = Vec::new();
    let mut missing = Vec::new();
    for c in &mut directory.contracts {
        if c.document_id.is_some_and(|did| !docs.contains(&did)) {
            missing.push(c.id);
            c.document_id = None;
        }
        for (kind, date) in [("service", &c.next), ("renewal", &c.renewal)] {
            if !date.is_empty() && date <= &through {
                due.push(json!({"contract_id":c.id,"kind":kind,"date":date}));
            }
        }
    }
    due.sort_by(|a, b| a["date"].as_str().cmp(&b["date"].as_str()));
    let output = json!({"today":today.to_string(),"through":through.to_string(),"version":property.version,
        "suppliers":directory.suppliers,"contracts":directory.contracts,"missing_documents":missing,"due":due});
    db.finish(
        "Viewed service contracts",
        Some(pid),
        None,
        Some(property.version),
        false,
    )
    .await?;
    Ok(Json(output))
}

pub async fn save_service(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    Json(input): Json<ServiceInput>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    db.owner()?;
    let property = db.edit(pid).await?;
    if let ServiceInput::Contract {
        document_id: Some(did),
        ..
    } = &input
        && !db
            .documents(pid)
            .await?
            .iter()
            .any(|d| d.evidence.id == *did)
    {
        return Err(Error::Invalid("Choose a document from this property."));
    }
    let mut reg = db.register(pid).await?;
    let (id, action) = reg
        .services
        .apply(input, OffsetDateTime::now_utc().date())?;
    db.save(pid, &reg).await?;
    db.changed(action, &property, Some(id)).await?;
    Ok(Json(json!({"id":id,"version":property.version})))
}

fn line(input: &str) -> Result<String> {
    let value = required(input, 120)?;
    if value.chars().any(char::is_control) {
        return Err(Error::Invalid("Use one line for each name and title."));
    }
    Ok(value)
}

fn day(s: &str) -> Result<Date> {
    date(s)?;
    Date::parse(s, format_description!("[year]-[month]-[day]"))
        .map_err(|_| Error::Invalid("Check the service date."))
}

fn advance(scheduled: Date, interval: &str, anchor: u8) -> Result<String> {
    let next = match interval {
        "once" => return Ok(String::new()),
        "weekly" => scheduled.checked_add(Duration::days(7)),
        "fortnightly" => scheduled.checked_add(Duration::days(14)),
        "monthly" | "quarterly" | "yearly" => {
            let count = match interval {
                "monthly" => 1,
                "quarterly" => 3,
                _ => 12,
            };
            let month = scheduled.month().nth_next(count);
            let year = scheduled.year() + i32::from(month <= scheduled.month());
            Date::from_calendar_date(year, month, anchor.min(month.length(year))).ok()
        }
        _ => return Err(Error::Invalid("Choose a service interval.")),
    };
    next.map(|d| d.to_string()).ok_or(Error::Invalid(
        "The next service would fall outside the calendar.",
    ))
}

impl Services {
    pub(super) fn billable(&self) -> Vec<Value> {
        self.contracts.iter().map(|c|json!({"id":c.id,"title":c.title,"visits":c.visits.iter().map(|v|json!({"scheduled":v.scheduled,"date":v.date,"cost":v.cost})).collect::<Vec<_>>()})).collect()
    }
    pub(super) fn invoice_cost(&self, id: i64, scheduled: &str) -> Result<i64> {
        let v = self
            .contracts
            .iter()
            .find(|c| c.id == id)
            .and_then(|c| c.visits.iter().find(|v| v.scheduled == scheduled))
            .ok_or(Error::Invalid(
                "Choose a completed visit from this property.",
            ))?;
        Ok(domain::cents(&v.cost)?)
    }
    fn apply(&mut self, input: ServiceInput, today: Date) -> Result<(i64, &'static str)> {
        match input {
            ServiceInput::Supplier {
                id,
                name,
                category,
                contact,
                email,
                phone,
            } => {
                let name = line(&name)?;
                let contact = if contact.trim().is_empty() {
                    String::new()
                } else {
                    line(&contact)?
                };
                let email = email.trim().to_string();
                let phone = phone.trim().to_string();
                if !matches!(
                    category.as_str(),
                    "cleaning"
                        | "gardening"
                        | "plumbing"
                        | "electrical"
                        | "heating"
                        | "lift"
                        | "security"
                        | "insurance"
                        | "management"
                        | "other"
                ) {
                    return Err(Error::Invalid("Choose a supplier category."));
                }
                if !email.is_empty() && !tenancies::valid_email(&email) {
                    return Err(Error::Invalid("Enter one email address or leave it blank."));
                }
                if !phone.is_empty() && !tenancies::valid_phone(&phone) {
                    return Err(Error::Invalid(
                        "Enter a number with 6 to 15 digits or leave it blank.",
                    ));
                }
                if self
                    .suppliers
                    .iter()
                    .any(|s| Some(s.id) != id && s.name.to_lowercase() == name.to_lowercase())
                {
                    return Err(Error::Invalid("A supplier with that name already exists."));
                }
                let key = id.unwrap_or_else(new_id);
                let supplier = Supplier {
                    id: key,
                    name,
                    category,
                    contact,
                    email,
                    phone,
                };
                if id.is_some() {
                    *self
                        .suppliers
                        .iter_mut()
                        .find(|s| s.id == key)
                        .ok_or(Error::Missing)? = supplier;
                } else if self.suppliers.len() < 300 {
                    self.suppliers.push(supplier);
                } else {
                    return Err(Error::Invalid("This property already has 300 suppliers."));
                }
                Ok((key, "Saved supplier"))
            }
            ServiceInput::Contract {
                id,
                supplier_id,
                title,
                interval,
                cost,
                next,
                renewal,
                document_id,
            } => {
                if !self.suppliers.iter().any(|s| s.id == supplier_id) {
                    return Err(Error::Invalid("Choose an existing supplier."));
                }
                let title = line(&title)?;
                let cost = domain::amount(cost.trim())?;
                if !renewal.is_empty() {
                    date(&renewal)?;
                }
                let mut anchor = if next.is_empty() && interval == "once" {
                    0
                } else {
                    day(&next)?.day()
                };
                if !matches!(
                    interval.as_str(),
                    "once" | "weekly" | "fortnightly" | "monthly" | "quarterly" | "yearly"
                ) {
                    return Err(Error::Invalid("Choose a service interval."));
                }
                let key = id.unwrap_or_else(new_id);
                let previous = if id.is_some() {
                    Some(
                        self.contracts
                            .iter()
                            .position(|c| c.id == key)
                            .ok_or(Error::Missing)?,
                    )
                } else {
                    None
                };
                let mut visits = Vec::new();
                if let Some(index) = previous {
                    let old = &mut self.contracts[index];
                    // Keep the original service day after a short month or an unrelated edit.
                    if old.next == next && old.interval == interval {
                        anchor = old.anchor;
                    }
                    visits = std::mem::take(&mut old.visits);
                }
                let contract = Contract {
                    id: key,
                    supplier_id,
                    title,
                    interval,
                    cost,
                    next,
                    renewal,
                    document_id,
                    anchor,
                    visits,
                };
                if let Some(index) = previous {
                    self.contracts[index] = contract;
                } else if self.contracts.len() < 500 {
                    self.contracts.push(contract);
                } else {
                    return Err(Error::Invalid("This property already has 500 contracts."));
                }
                Ok((key, "Saved service contract"))
            }
            ServiceInput::Complete { id, date, note } => {
                let completed = day(&date)?;
                if self.contracts.iter().map(|c| c.visits.len()).sum::<usize>() >= 2000 {
                    return Err(Error::Invalid(
                        "This property already has 2,000 service visits.",
                    ));
                }
                let c = self
                    .contracts
                    .iter_mut()
                    .find(|c| c.id == id)
                    .ok_or(Error::Missing)?;
                if c.next.is_empty() {
                    return Err(Error::Invalid("Set the next service date first."));
                }
                if completed > today || c.visits.last().is_some_and(|v| date <= v.date) {
                    return Err(Error::Invalid(
                        "Choose a date after the last visit and no later than today.",
                    ));
                }
                if c.visits.len() >= 500 {
                    return Err(Error::Invalid("This contract already has 500 visits."));
                }
                let supplier = self
                    .suppliers
                    .iter()
                    .find(|s| s.id == c.supplier_id)
                    .ok_or(Error::Missing)?;
                let note = if note.trim().is_empty() {
                    String::new()
                } else {
                    required(&note, 300)?
                };
                let next = advance(day(&c.next)?, &c.interval, c.anchor)?;
                c.visits.push(Visit {
                    date,
                    scheduled: std::mem::replace(&mut c.next, next),
                    supplier: supplier.name.clone(),
                    cost: c.cost.clone(),
                    note,
                });
                Ok((id, "Logged service visit"))
            }
            ServiceInput::RemoveSupplier { id } => {
                if self.contracts.iter().any(|c| c.supplier_id == id) {
                    return Err(Error::Invalid(
                        "Reassign or remove this supplier’s contracts first.",
                    ));
                }
                let index = self
                    .suppliers
                    .iter()
                    .position(|s| s.id == id)
                    .ok_or(Error::Missing)?;
                self.suppliers.remove(index);
                Ok((id, "Removed supplier"))
            }
            ServiceInput::RemoveContract { id } => {
                let index = self
                    .contracts
                    .iter()
                    .position(|c| c.id == id)
                    .ok_or(Error::Missing)?;
                self.contracts.remove(index);
                Ok((id, "Removed service contract"))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calendar_recurring_visits_recover_anchor_days() {
        for (from, interval, anchor, to) in [
            ("2027-01-31", "monthly", 31, "2027-02-28"),
            ("2027-02-28", "monthly", 31, "2027-03-31"),
            ("2027-11-30", "quarterly", 30, "2028-02-29"),
            ("2028-02-29", "yearly", 29, "2029-02-28"),
            ("2027-12-28", "fortnightly", 28, "2028-01-11"),
            ("2026-12-28", "once", 28, ""),
        ] {
            assert_eq!(advance(day(from).unwrap(), interval, anchor).unwrap(), to);
        }
        assert!(advance(day("9999-12-31").unwrap(), "yearly", 31).is_err());
    }
}
