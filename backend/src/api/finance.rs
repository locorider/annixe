use super::*;
use serde::Serialize;
use std::collections::{BTreeSet, HashMap};
use time::Duration;

#[derive(Default, Serialize, Deserialize)]
pub struct Finance {
    ledger: Vec<Entry>,
    valuation: Option<Valuation>,
    scenarios: Vec<Scenario>,
}

#[derive(Serialize, Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Charge,
    Payment,
    Expense,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    id: i64,
    kind: Kind,
    unit: String,
    date: String,
    amount_cents: i64,
    reference: String,
    charge_id: Option<i64>,
    void_reason: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Valuation {
    date: String,
    amount_cents: i64,
    reference: String,
}

#[derive(Serialize, Deserialize)]
struct Scenario {
    id: i64,
    title: String,
    budget_cents: i64,
    months: u8,
    lost_rent_cents: i64,
    added_rent_cents: i64,
    savings_cents: i64,
    extra_cost_cents: i64,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum FinanceInput {
    Charge {
        unit: String,
        date: String,
        amount: String,
        reference: String,
    },
    Payment {
        charge_id: i64,
        date: String,
        amount: String,
        reference: String,
    },
    Expense {
        unit: String,
        date: String,
        amount: String,
        reference: String,
    },
    Void {
        id: i64,
        reason: String,
    },
    Valuation {
        date: String,
        amount: String,
        reference: String,
    },
    Scenario {
        id: Option<i64>,
        title: String,
        budget: String,
        months: u8,
        lost_rent: String,
        added_rent: String,
        savings: String,
        extra_cost: String,
    },
    RemoveScenario {
        id: i64,
    },
}

pub async fn finance(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    db.owner()?;
    let p = db.property(pid).await?;
    let reg = db.register(pid).await?;
    let mut payload = reg.finance.statement(OffsetDateTime::now_utc().date());
    payload["units"] = json!(unit_codes(&reg));
    payload["version"] = json!(p.version);
    db.finish("Viewed finances", Some(pid), None, Some(p.version), false)
        .await?;
    Ok(Json(payload))
}

pub async fn save_finance(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    Json(input): Json<FinanceInput>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    db.owner()?;
    let p = db.edit(pid).await?;
    let mut reg = db.register(pid).await?;
    let today = OffsetDateTime::now_utc().date().to_string();
    let (id, action) = apply(&mut reg, input, &today)?;
    db.save(pid, &reg).await?;
    db.changed(action, &p, Some(id)).await?;
    Ok(Json(json!({"id": id, "version": p.version})))
}

fn unit_codes(reg: &Register) -> BTreeSet<&str> {
    reg.units
        .iter()
        .map(|u| u.unit.as_str())
        .chain(reg.plans.iter().map(|u| u.unit.as_str()))
        .collect()
}

fn note(raw: &str) -> Result<String> {
    let value = required(raw, 120)?;
    if value.chars().any(char::is_control) {
        return Err(Error::Invalid("Keep the description on one line."));
    }
    Ok(value)
}

fn positive(raw: &str) -> Result<i64> {
    let value = domain::cents(raw.trim())?;
    if value == 0 {
        return Err(Error::Invalid("The amount must be greater than zero."));
    }
    Ok(value)
}

fn recorded(day: &str, today: &str) -> Result<String> {
    if day > today {
        return Err(Error::Invalid("Only charges can have a future date."));
    }
    date(day)
}

fn apply(reg: &mut Register, input: FinanceInput, today: &str) -> Result<(i64, &'static str)> {
    use FinanceInput::*;
    let id = new_id();
    let (kind, unit, day, value, reference, charge_id, action) = match input {
        Charge {
            unit,
            date: due,
            amount,
            reference,
        } => (
            Kind::Charge,
            unit,
            date(&due)?,
            positive(&amount)?,
            reference,
            None,
            "Added rent charge",
        ),
        Expense {
            unit,
            date,
            amount,
            reference,
        } => (
            Kind::Expense,
            unit,
            recorded(&date, today)?,
            positive(&amount)?,
            reference,
            None,
            "Recorded operating expense",
        ),
        Payment {
            charge_id,
            date,
            amount,
            reference,
        } => {
            let charge = reg
                .finance
                .ledger
                .iter()
                .find(|e| e.id == charge_id && e.kind == Kind::Charge && e.void_reason.is_none())
                .ok_or(Error::Missing)?;
            let amount = positive(&amount)?;
            let paid = reg
                .finance
                .ledger
                .iter()
                .filter(|e| e.charge_id == Some(charge_id) && e.void_reason.is_none())
                .map(|e| e.amount_cents)
                .sum::<i64>();
            if paid + amount > charge.amount_cents {
                return Err(Error::Invalid(
                    "This payment exceeds the remaining balance.",
                ));
            }
            (
                Kind::Payment,
                charge.unit.clone(),
                recorded(&date, today)?,
                amount,
                reference,
                Some(charge_id),
                "Recorded rent payment",
            )
        }
        Void { id, reason } => {
            let ledger = &mut reg.finance.ledger;
            if ledger
                .iter()
                .any(|e| e.charge_id == Some(id) && e.void_reason.is_none())
            {
                return Err(Error::Invalid(
                    "Void the payments against this charge first.",
                ));
            }
            let item = ledger
                .iter_mut()
                .find(|e| e.id == id && e.void_reason.is_none())
                .ok_or(Error::Missing)?;
            reg.accounting.open(&item.date)?;
            item.void_reason = Some(note(&reason)?);
            return Ok((id, "Voided ledger entry"));
        }
        Valuation {
            date,
            amount,
            reference,
        } => {
            reg.finance.valuation = Some(self::Valuation {
                date: recorded(&date, today)?,
                amount_cents: positive(&amount)?,
                reference: note(&reference)?,
            });
            return Ok((id, "Set property value"));
        }
        Scenario {
            id: edit,
            title,
            budget,
            months,
            lost_rent,
            added_rent,
            savings,
            extra_cost,
        } => {
            if months > 60 {
                return Err(Error::Invalid("Enter a work period of 0 to 60 months."));
            }
            let scenario = self::Scenario {
                id: edit.unwrap_or(id),
                title: note(&title)?,
                budget_cents: positive(&budget)?,
                months,
                lost_rent_cents: domain::cents(lost_rent.trim())?,
                added_rent_cents: domain::cents(added_rent.trim())?,
                savings_cents: domain::cents(savings.trim())?,
                extra_cost_cents: domain::cents(extra_cost.trim())?,
            };
            let scenarios = &mut reg.finance.scenarios;
            if let Some(edit) = edit {
                *scenarios
                    .iter_mut()
                    .find(|s| s.id == edit)
                    .ok_or(Error::Missing)? = scenario;
                return Ok((edit, "Edited renovation scenario"));
            }
            if scenarios.len() >= 50 {
                return Err(Error::Invalid("This property already has 50 scenarios."));
            }
            scenarios.push(scenario);
            return Ok((id, "Added renovation scenario"));
        }
        RemoveScenario { id } => {
            let scenarios = &mut reg.finance.scenarios;
            let index = scenarios
                .iter()
                .position(|s| s.id == id)
                .ok_or(Error::Missing)?;
            scenarios.remove(index);
            return Ok((id, "Removed renovation scenario"));
        }
    };
    reg.accounting.open(&day)?;
    let unit = unit.trim().to_uppercase();
    // Payments inherit the original unit even after it leaves the inventory.
    if kind != Kind::Payment
        && (kind == Kind::Charge || !unit.is_empty())
        && !unit_codes(reg).contains(unit.as_str())
    {
        return Err(Error::Invalid(
            "Select a unit on the roll or building plan.",
        ));
    }
    let ledger = &mut reg.finance.ledger;
    if ledger.len() >= 10_000 {
        return Err(Error::Invalid(
            "This property has reached 10,000 ledger entries.",
        ));
    }
    let reference = note(&reference)?;
    if ledger.iter().any(|e| {
        e.kind == kind && e.reference.eq_ignore_ascii_case(&reference) && e.void_reason.is_none()
    }) {
        return Err(Error::Invalid(
            "That reference is in use. Check the ledger before recording a second entry.",
        ));
    }
    ledger.push(Entry {
        id,
        kind,
        unit,
        date: day,
        amount_cents: value,
        reference,
        charge_id,
        void_reason: None,
    });
    Ok((id, action))
}

impl Scenario {
    fn projection(&self) -> Value {
        let work = i64::from(self.months);
        let spent = self.budget_cents + work * self.lost_rent_cents;
        let increase = self.added_rent_cents + self.savings_cents - self.extra_cost_cents;
        let payback = (increase > 0).then(|| work + (spent + increase - 1) / increase);
        let mut result = json!(self);
        result["payback_months"] = json!(payback);
        result["monthly_net_cents"] = json!(increase);
        result["five_year_cents"] = json!((60 - work) * increase - spent);
        result
    }
}

impl Finance {
    pub(super) fn postings(&self, today: &str) -> Vec<super::exchange::Posting> {
        self.ledger
            .iter()
            .filter(|e| e.void_reason.is_none() && e.date.as_str() <= today)
            .map(|e| {
                let (debit, credit, label) = match e.kind {
                    Kind::Charge => ("1100", "3200", "Rent charge"),
                    Kind::Payment => ("1020", "1100", "Rent received"),
                    Kind::Expense => ("6000", "1020", "Expense paid"),
                };
                super::exchange::Posting {
                    date: e.date.clone(),
                    reference: format!("ANX-{}", e.id),
                    description: format!("{label} {}", e.unit).trim_end().into(),
                    debit: debit.into(),
                    credit: credit.into(),
                    amount_cents: e.amount_cents,
                }
            })
            .collect()
    }
    pub(super) fn statement(&self, day: Date) -> Value {
        let today = day.to_string();
        let start = (day - Duration::days(364)).to_string();
        let mut payments = HashMap::<i64, i64>::new();
        let mut received = 0i64;
        let mut expenses = 0i64;
        for e in self
            .ledger
            .iter()
            .filter(|e| e.void_reason.is_none() && e.date <= today)
        {
            if let Some(id) = e.charge_id {
                *payments.entry(id).or_default() += e.amount_cents;
            }
            if e.date >= start {
                match e.kind {
                    Kind::Payment => received += e.amount_cents,
                    Kind::Expense => expenses += e.amount_cents,
                    Kind::Charge => {}
                }
            }
        }
        let net = received - expenses;
        // 10,000 entries of at most 9,999,999,999 centimes keep even basis points within i64.
        let yield_pct = self
            .valuation
            .as_ref()
            .filter(|_| received > 0 || expenses > 0)
            .map(|v| {
                let magnitude = (net.abs() * 10_000 + v.amount_cents / 2) / v.amount_cents;
                domain::chf(net.signum() * magnitude)
            });
        let mut overdue = 0;
        let mut outstanding = 0;
        let entries: Vec<_> = self
            .ledger
            .iter()
            .map(|e| {
                let mut result = json!(e);
                if e.void_reason.is_none() && e.kind == Kind::Charge {
                    let balance = e.amount_cents - payments.get(&e.id).copied().unwrap_or(0);
                    result["remaining_cents"] = json!(balance);
                    if e.date <= today {
                        outstanding += balance;
                    }
                    if e.date < today {
                        overdue += balance;
                    }
                }
                result
            })
            .collect();
        let scenarios: Vec<_> = self.scenarios.iter().map(Scenario::projection).collect();
        json!({
            "today":today, "start":start, "received_cents":received, "expenses_cents":expenses,
            "net_cents":net, "overdue_cents":overdue, "outstanding_cents":outstanding,
            "yield_pct":yield_pct, "valuation":self.valuation, "ledger":entries, "scenarios":scenarios
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apply_json(reg: &mut Register, input: Value) -> Result<i64> {
        let command: FinanceInput = serde_json::from_value(input).unwrap();
        apply(reg, command, "2028-02-29").map(|(id, _)| id)
    }

    #[test]
    fn cash_window_does_not_reset_old_balances() {
        let mut reg = Register {
            units: domain::parse_roll(include_str!("../../../samples/rent-roll.csv")).unwrap(),
            ..Register::default()
        };
        let charge=apply_json(&mut reg,json!({"kind":"charge","unit":"A-02","date":"2027-02-28","amount":"201","reference":"Lease"})).unwrap();
        for (day, amount) in [
            ("2027-03-01", "100"),
            ("2027-03-02", "0.01"),
            ("2028-02-29", "0.02"),
        ] {
            apply_json(&mut reg,json!({"kind":"payment","charge_id":charge,"date":day,"amount":amount,"reference":day})).unwrap();
        }
        apply_json(
            &mut reg,
            json!({"kind":"valuation","date":"2028-01-01","amount":"4","reference":"Owner"}),
        )
        .unwrap();
        let day = Date::parse("2028-02-29", format_description!("[year]-[month]-[day]")).unwrap();
        let statement = reg.finance.statement(day);
        assert_eq!(statement["start"], "2027-03-02");
        assert_eq!(statement["received_cents"], 3);
        assert_eq!(statement["yield_pct"], "0.75");
        assert_eq!(statement["overdue_cents"], 10097);
    }

    #[test]
    fn renovation_break_even_includes_disruption_and_rounds_up() {
        let mut reg = Register::default();
        let mut input = json!({"kind":"scenario","title":"Heating","budget":"5000","months":3,"lost_rent":"750","added_rent":"200","savings":"110","extra_cost":"10"});
        let id = apply_json(&mut reg, input.clone()).unwrap();
        let result = reg.finance.scenarios[0].projection();
        assert_eq!(result["payback_months"], 28);
        assert_eq!(result["five_year_cents"], 985000);
        input["id"] = json!(id);
        input["extra_cost"] = json!("310");
        apply_json(&mut reg, input).unwrap();
        assert_eq!(reg.finance.scenarios.len(), 1);
        let updated = reg.finance.scenarios[0].projection();
        assert!(updated["payback_months"].is_null());
        assert_eq!(updated["five_year_cents"], -725000);
    }
}
