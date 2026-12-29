use super::*;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlanUnit {
    pub(crate) unit: String,
    level: i16,
    position: u16,
    #[serde(default)]
    area: String,
    #[serde(default)]
    rooms: String,
    #[serde(default)]
    asking: String,
    #[serde(default)]
    vacant_since: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Layout {
    #[serde(default)]
    units: Vec<PlanUnit>,
    #[serde(default)]
    remove: Vec<String>,
}

fn positive(value: &mut String, limit: i64, error: &'static str) -> Result<()> {
    if value.is_empty() {
        return Ok(());
    }
    let n = domain::cents(value).map_err(|_| Error::Invalid(error))?;
    if !(1..=limit).contains(&n) {
        return Err(Error::Invalid(error));
    }
    *value = domain::chf(n);
    Ok(())
}

fn vacancy_conflicts(unit: &PlanUnit, today: &str, leases: &[Tenancy]) -> bool {
    !unit.vacant_since.is_empty()
        && leases.iter().any(|t| {
            t.unit == unit.unit
                && t.start.as_str() <= today
                && (t.end.is_empty() || t.end >= unit.vacant_since)
        })
}

// A later lease ends a vacancy permanently, even if that lease has since ended.
pub(super) fn expire_vacancies(reg: &mut Register) {
    let today = OffsetDateTime::now_utc().date().to_string();
    for plan in &mut reg.plans {
        if vacancy_conflicts(plan, &today, &reg.tenancies) {
            plan.vacant_since.clear();
        }
    }
}

fn update(reg: &mut Register, mut layout: Layout, today: &str) -> Result<()> {
    if !(1..=2000).contains(&(layout.units.len() + layout.remove.len())) {
        return Err(Error::Invalid("Submit between 1 and 2,000 changes."));
    }
    let mut changes = BTreeSet::new();
    for unit in &layout.remove {
        if !reg.plans.iter().any(|u| &u.unit == unit) || !changes.insert(unit.clone()) {
            return Err(Error::Invalid("Choose an existing placement once."));
        }
        if !reg.units.iter().any(|u| &u.unit == unit)
            && reg
                .tenancies
                .iter()
                .any(|t| &t.unit == unit && (t.end.is_empty() || t.end.as_str() >= today))
        {
            return Err(Error::Invalid(
                "Keep this unit on the plan or rent roll while a current or future tenancy exists.",
            ));
        }
    }
    for u in &mut layout.units {
        u.unit = u.unit.trim().to_uppercase();
        if !domain::valid_unit(&u.unit) || !changes.insert(u.unit.clone()) {
            return Err(Error::Invalid(
                "Enter each unit code once, using up to 32 letters, numbers or separators.",
            ));
        }
        if !(-20..=250).contains(&u.level) || !(1..=2000).contains(&u.position) {
            return Err(Error::Invalid(
                "Use a floor from -20 to 250 and a position from 1 to 2,000.",
            ));
        }
        positive(
            &mut u.area,
            100_000_000,
            "Enter an area above zero with up to two decimal places.",
        )?;
        positive(
            &mut u.rooms,
            10000,
            "Enter a room count above zero and at most 100.",
        )?;
        positive(
            &mut u.asking,
            9_999_999_999,
            "Enter a positive asking rent in CHF.",
        )?;
        if !u.vacant_since.is_empty() {
            date(&u.vacant_since)?;
            if u.vacant_since.as_str() > today || vacancy_conflicts(u, today, &reg.tenancies) {
                return Err(Error::Invalid(
                    "A confirmed vacancy must start by today and after the last tenancy.",
                ));
            }
        }
    }
    reg.plans.retain(|u| !changes.contains(&u.unit));
    reg.plans.extend(layout.units);
    if reg.plans.len() > 2000 {
        return Err(Error::Invalid("The plan holds up to 2,000 units."));
    }
    reg.plans.sort_by_key(|u| (-u.level, u.position));
    if reg
        .plans
        .windows(2)
        .any(|pair| pair[0].level == pair[1].level && pair[0].position == pair[1].position)
    {
        return Err(Error::Invalid(
            "Another unit has that position on this floor. Choose a different position.",
        ));
    }
    Ok(())
}

pub async fn save_plan(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    Json(layout): Json<Layout>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    db.owner()?;
    let p = db.edit(pid).await?;
    let mut reg = db.register(pid).await?;
    expire_vacancies(&mut reg);
    update(
        &mut reg,
        layout,
        &OffsetDateTime::now_utc().date().to_string(),
    )?;
    db.save(pid, &reg).await?;
    db.changed("Updated building plan", &p, None).await?;
    Ok(Json(json!({"version":p.version})))
}

pub(super) fn inventory(reg: &Register, today: &str, names: bool) -> Vec<Value> {
    let mut active = BTreeMap::<&str, &Tenancy>::new();
    let mut future = BTreeMap::<&str, &Tenancy>::new();
    for t in &reg.tenancies {
        if t.start.as_str() > today {
            let next = future.entry(&t.unit).or_insert(t);
            if next.start > t.start {
                *next = t;
            }
        } else if t.end.is_empty() || t.end.as_str() >= today {
            active.insert(&t.unit, t);
        }
    }
    let contact = |lease: Option<&&Tenancy>| {
        lease
            .filter(|_| names)
            .map(|t| json!({"name":t.name,"start":t.start,"end":t.end,"id":t.id}))
    };
    let mut units = Vec::new();
    let mut placed = BTreeSet::new();
    let mut add = |key: &str, plan: Option<&PlanUnit>| {
        let current = active.get(key);
        let status = if current.is_some() {
            "rented"
        } else if plan.is_some_and(|u| !u.vacant_since.is_empty()) {
            "vacant"
        } else {
            "unknown"
        };
        units.push(json!({"unit":key,"plan":plan,"status":status,"current":contact(current),"next":contact(future.get(key))}));
    };
    for u in &reg.plans {
        placed.insert(u.unit.as_str());
        add(&u.unit, Some(u));
    }
    for u in &reg.units {
        if placed.insert(&u.unit) {
            add(&u.unit, None);
        }
    }
    for &unit in active.keys().chain(future.keys()) {
        if placed.insert(unit) {
            add(unit, None);
        }
    }
    units
}

pub async fn plan(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    let p = db.property(pid).await?;
    if !p.full {
        return Err(Error::Forbidden);
    }
    let mut reg = db.register(pid).await?;
    let today = OffsetDateTime::now_utc().date().to_string();
    expire_vacancies(&mut reg);
    let names = matches!(db.role.as_str(), "owner" | "reviewer");
    let units = inventory(&reg, &today, names);
    db.finish(
        "Viewed building plan",
        Some(pid),
        None,
        Some(p.version),
        false,
    )
    .await?;
    Ok(Json(
        json!({"version":p.version,"today":today,"units":units}),
    ))
}
