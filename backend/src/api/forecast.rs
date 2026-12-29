use super::*;
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Default, Serialize, Deserialize)]
pub struct Forecasts(Vec<SavedPlan>);

#[derive(Serialize, Deserialize)]
struct SavedPlan {
    id: i64,
    name: String,
    assumptions: Assumptions,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Assumptions {
    opening: String,
    costs: String,
    loss_pct: String,
    fill_month: u8,
    capex: String,
    capex_month: u8,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum ForecastInput {
    Preview {
        assumptions: Assumptions,
    },
    Export {
        assumptions: Assumptions,
    },
    Save {
        id: Option<i64>,
        name: String,
        assumptions: Assumptions,
    },
    Remove {
        id: i64,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ForecastRequest {
    today: String,
    input: ForecastInput,
}

#[derive(Default, Serialize)]
struct Basis {
    rent_cents: i64,
    asking_cents: i64,
    rented: BTreeMap<String, i64>,
    vacant: BTreeMap<String, i64>,
    excluded: BTreeMap<String, &'static str>,
    ending: usize,
}

fn basis(reg: &mut Register, day: Date) -> Result<Basis> {
    building::expire_vacancies(reg);
    let today = day.to_string();
    let roll = reg
        .units
        .iter()
        .map(|r| (r.unit.as_str(), r.expected.as_str()))
        .collect::<BTreeMap<_, _>>();
    let mut basis = Basis::default();
    for u in building::inventory(reg, &today, false) {
        let code = u["unit"].as_str().ok_or(Error::Internal)?;
        let status = &u["status"];
        let asking = u["plan"]["asking"]
            .as_str()
            .filter(|price| !price.is_empty());
        if status == "rented"
            && let Some(value) = roll.get(code)
        {
            let amount = domain::cents(value)?;
            basis.rent_cents += amount;
            basis.rented.insert(code.to_owned(), amount);
        } else if status == "vacant"
            && let Some(value) = asking
        {
            let amount = domain::cents(value)?;
            basis.asking_cents += amount;
            basis.vacant.insert(code.to_owned(), amount);
        } else {
            let reason = if status == "rented" {
                "No roll rent"
            } else if status == "vacant" {
                "No asking rent"
            } else {
                "Occupancy unknown"
            };
            basis.excluded.insert(code.to_owned(), reason);
        }
    }
    let last = month(day, 12);
    basis.ending = reg
        .tenancies
        .iter()
        .filter(|lease| {
            basis.rented.contains_key(&lease.unit)
                && lease.start <= today
                && lease.end >= today
                && lease.end.get(..7).is_some_and(|m| m <= last.as_str())
        })
        .count();
    Ok(basis)
}

fn month(day: Date, ahead: i32) -> String {
    let index = day.month() as i32 - 1 + ahead;
    format!("{:04}-{:02}", day.year() + index / 12, index % 12 + 1)
}

#[derive(Serialize)]
struct Row {
    month: String,
    opening_cents: i64,
    rent_cents: i64,
    letting_cents: i64,
    loss_cents: i64,
    costs_cents: i64,
    capex_cents: i64,
    net_cents: i64,
    closing_cents: i64,
}

fn project(start: Date, basis: &Basis, plan: &Assumptions) -> Result<Vec<Row>> {
    let costs = domain::cents(&plan.costs)?;
    let capital = domain::cents(&plan.capex)?;
    let loss = domain::cents(&plan.loss_pct).map_err(|_| {
        Error::Invalid("Use a loss rate from 0 to 100 with at most two decimal places.")
    })?;
    if loss > 10_000 || plan.fill_month > 12 || !(1..=12).contains(&plan.capex_month) {
        return Err(Error::Invalid(
            "Check the months and use a loss rate between 0 and 100%.",
        ));
    }
    let mut cash = match plan.opening.strip_prefix('-') {
        Some(raw) => -domain::cents(raw)?,
        None => domain::cents(&plan.opening)?,
    };
    let mut rows = Vec::with_capacity(12);
    for n in 1..=12 {
        let opening = cash;
        let letting = if plan.fill_month > 0 && n >= plan.fill_month {
            basis.asking_cents
        } else {
            0
        };
        let gross = basis.rent_cents + letting;
        let deduction = (gross * loss + 5_000) / 10_000;
        let capex = if n == plan.capex_month { capital } else { 0 };
        let net = gross - deduction - costs - capex;
        cash += net;
        rows.push(Row {
            month: month(start, n.into()),
            opening_cents: opening,
            rent_cents: basis.rent_cents,
            letting_cents: letting,
            loss_cents: deduction,
            costs_cents: costs,
            capex_cents: capex,
            net_cents: net,
            closing_cents: cash,
        });
    }
    Ok(rows)
}

fn csv(rows: &[Row]) -> Result<Vec<u8>> {
    let mut writer = csv::Writer::from_writer(Vec::new());
    writer
        .write_record([
            "month",
            "opening_chf",
            "occupied_rent_chf",
            "new_let_chf",
            "loss_chf",
            "costs_chf",
            "capex_chf",
            "net_chf",
            "closing_chf",
        ])
        .map_err(|_| Error::Internal)?;
    for r in rows {
        writer
            .write_record([
                r.month.clone(),
                domain::chf(r.opening_cents),
                domain::chf(r.rent_cents),
                domain::chf(r.letting_cents),
                domain::chf(r.loss_cents),
                domain::chf(r.costs_cents),
                domain::chf(r.capex_cents),
                domain::chf(r.net_cents),
                domain::chf(r.closing_cents),
            ])
            .map_err(|_| Error::Internal)?;
    }
    writer.into_inner().map_err(|_| Error::Internal)
}

pub async fn forecast(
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
    let day = OffsetDateTime::now_utc().date();
    let mut reg = db.register(pid).await?;
    let basis = basis(&mut reg, day)?;
    let defaults = Assumptions {
        opening: "0".into(),
        costs: "0".into(),
        loss_pct: "0".into(),
        fill_month: 0,
        capex: "0".into(),
        capex_month: 1,
    };
    let mut plans = Vec::new();
    for plan in &reg.forecasts.0 {
        plans.push(json!({"plan":plan, "rows": project(day,&basis,&plan.assumptions)?}));
    }
    let payload = json!({"version":property.version,"today":day.to_string(),"basis":basis,"plans":plans,
        "initial":{"plan":{"id":null,"name":"Base case","assumptions":defaults},"rows":project(day,&basis,&defaults)?}});
    db.finish(
        "Viewed cash forecast",
        Some(pid),
        None,
        Some(property.version),
        false,
    )
    .await?;
    Ok(Json(payload))
}

pub async fn save_forecast(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    Json(command): Json<ForecastRequest>,
) -> Result<Response> {
    use ForecastInput::*;
    let mut db = Session::begin(app, access).await?;
    db.owner()?;
    let day = OffsetDateTime::now_utc().date();
    if command.today != day.to_string() {
        return Err(Error::Stale);
    }
    let preview = matches!(command.input, Preview { .. } | Export { .. });
    let p = if preview {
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
    let mut reg = db.register(pid).await?;
    let (id, action) = match command.input {
        Remove { id } => {
            let plans = &mut reg.forecasts.0;
            let position = plans
                .iter()
                .position(|p| p.id == id)
                .ok_or(Error::Missing)?;
            plans.remove(position);
            (id, "Removed forecast plan")
        }
        Save {
            id,
            name,
            assumptions,
        } => {
            let name = required(&name, 80)?;
            if name.chars().any(char::is_control) {
                return Err(Error::Invalid("Keep the plan name on one line."));
            }
            project(day, &Basis::default(), &assumptions)?;
            let plans = &mut reg.forecasts.0;
            if plans
                .iter()
                .any(|p| Some(p.id) != id && p.name.to_lowercase() == name.to_lowercase())
            {
                return Err(Error::Invalid("Choose a different plan name."));
            }
            let plan = SavedPlan {
                id: id.unwrap_or_else(new_id),
                name,
                assumptions,
            };
            let plan_id = plan.id;
            if id.is_some() {
                *plans
                    .iter_mut()
                    .find(|p| p.id == plan_id)
                    .ok_or(Error::Missing)? = plan;
            } else {
                if plans.len() >= 30 {
                    return Err(Error::Invalid("Remove a plan to save another."));
                }
                plans.push(plan);
            }
            (plan_id, "Saved forecast plan")
        }
        Preview { assumptions } => {
            let rows = project(day, &basis(&mut reg, day)?, &assumptions)?;
            db.finish(
                "Previewed forecast plan",
                Some(pid),
                None,
                Some(p.version),
                false,
            )
            .await?;
            return Ok(Json(json!({"rows":rows})).into_response());
        }
        Export { assumptions } => {
            let rows = project(day, &basis(&mut reg, day)?, &assumptions)?;
            let data = csv(&rows)?;
            db.finish(
                "Exported forecast CSV",
                Some(pid),
                None,
                Some(p.version),
                false,
            )
            .await?;
            return Ok(attachment(
                data,
                "annixe-forecast.csv".to_string(),
                "text/csv; charset=utf-8",
            ));
        }
    };
    db.save(pid, &reg).await?;
    db.changed(action, &p, Some(id)).await?;
    Ok(Json(json!({"id":id,"version":p.version})).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn next_twelve_months_and_half_cent_deductions() {
        let day = time::macros::date!(2028 - 12 - 31);
        let rent = Basis {
            rent_cents: 1,
            asking_cents: 2,
            ..Default::default()
        };
        let terms = Assumptions {
            opening: "0".into(),
            costs: "0".into(),
            loss_pct: "50".into(),
            fill_month: 12,
            capex: "0".into(),
            capex_month: 1,
        };
        let rows = project(day, &rent, &terms).unwrap();
        assert_eq!(rows[0].month, "2029-01");
        assert_eq!(rows[0].loss_cents, 1);
        assert_eq!(rows[10].closing_cents, 0);
        assert_eq!(rows[11].month, "2029-12");
        assert_eq!(rows[11].loss_cents, 2);
        assert_eq!(rows[11].closing_cents, 1);
    }
}
