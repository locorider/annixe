use super::*;
use serde::Serialize;

#[derive(Deserialize, Serialize)]
pub struct Tenancy {
    pub(crate) id: i64,
    pub(crate) unit: String,
    pub(crate) name: String,
    email: String,
    phone: String,
    pub(crate) start: String,
    pub(crate) end: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, untagged)]
pub enum TenancyInput {
    Remove {
        id: i64,
        remove: bool,
    },
    Save {
        id: Option<i64>,
        unit: String,
        name: String,
        email: String,
        phone: String,
        start: String,
        end: String,
    },
}

pub async fn tenancies(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    let p = db.property(pid).await?;
    if !p.full || !matches!(db.role.as_str(), "owner" | "reviewer") {
        return Err(Error::Forbidden);
    }
    let mut tenancies = db.register(pid).await?.tenancies;
    tenancies.sort_by(|a, b| a.unit.cmp(&b.unit).then_with(|| b.start.cmp(&a.start)));
    db.finish("Viewed tenancies", Some(pid), None, Some(p.version), false)
        .await?;
    Ok(Json(json!({"tenancies": tenancies, "version": p.version})))
}

pub async fn save_tenancy(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    Json(input): Json<TenancyInput>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    if matches!(input, TenancyInput::Remove { .. }) {
        db.owner()?;
    }
    let p = db.edit(pid).await?;
    let mut reg = db.register(pid).await?;
    super::building::expire_vacancies(&mut reg);
    let (id, action) = apply(&mut reg, input)?;
    super::building::expire_vacancies(&mut reg);
    reg.maintenance.revoke(id);
    db.save(pid, &reg).await?;
    db.changed(action, &p, Some(id)).await?;
    Ok(Json(json!({"id": id, "version": p.version})))
}

fn apply(reg: &mut Register, input: TenancyInput) -> Result<(i64, &'static str)> {
    let TenancyInput::Save {
        id,
        unit,
        name,
        email,
        phone,
        start,
        end,
    } = input
    else {
        let TenancyInput::Remove { id, remove: true } = input else {
            return Err(Error::Invalid("Confirm removal of this tenancy."));
        };
        let index = reg
            .tenancies
            .iter()
            .position(|t| t.id == id)
            .ok_or(Error::Missing)?;
        reg.tenancies.swap_remove(index);
        return Ok((id, "Removed tenancy"));
    };

    let unit = unit.trim().to_uppercase();
    let name = required(&name, 120)?;
    if name.chars().any(char::is_control) {
        return Err(Error::Invalid("Enter the tenant name on one line."));
    }
    let email = email.trim().to_owned();
    if !email.is_empty() && !valid_email(&email) {
        return Err(Error::Invalid(
            "Enter a valid email address or leave it blank.",
        ));
    }
    let phone = phone.trim().to_owned();
    if !phone.is_empty() && !valid_phone(&phone) {
        return Err(Error::Invalid(
            "Enter a phone number with 6 to 15 digits or leave it blank.",
        ));
    }
    let start = date(&start)?;
    if !end.is_empty() && date(&end)? < start {
        return Err(Error::Invalid(
            "The last day must be on or after the start date.",
        ));
    }
    let existing = id
        .map(|id| {
            reg.tenancies
                .iter()
                .position(|t| t.id == id)
                .ok_or(Error::Missing)
        })
        .transpose()?;
    if let Some(index) = existing {
        let previous = &reg.tenancies[index];
        if unit != previous.unit {
            return Err(Error::Invalid("Start a new tenancy to change units."));
        }
        if !reg.units.iter().any(|u| u.unit == unit)
            && !reg.plans.iter().any(|u| u.unit == unit)
            && (end.is_empty()
                || name != previous.name
                || email != previous.email
                || phone != previous.phone
                || start != previous.start)
        {
            return Err(Error::Invalid(
                "This unit is no longer on the rent roll. You can only set its last day.",
            ));
        }
    } else {
        if !reg.plans.iter().any(|u| u.unit == unit) {
            reg.unit(&unit, true)?;
        }
        if reg.tenancies.len() >= 10_000 {
            return Err(Error::Invalid(
                "This property has reached the limit of 10,000 tenancies.",
            ));
        }
    }
    if reg.tenancies.iter().any(|t| {
        Some(t.id) != id
            && t.unit == unit
            && (end.is_empty() || t.start <= end)
            && (t.end.is_empty() || start <= t.end)
    }) {
        return Err(Error::Invalid(
            "These dates overlap another tenancy for this unit.",
        ));
    }
    let id = id.unwrap_or_else(new_id);
    let tenancy = Tenancy {
        id,
        unit,
        name,
        email,
        phone,
        start,
        end,
    };
    if let Some(index) = existing {
        reg.tenancies[index] = tenancy;
        Ok((id, "Updated tenancy"))
    } else {
        reg.tenancies.push(tenancy);
        Ok((id, "Added tenancy"))
    }
}

pub(super) fn valid_email(email: &str) -> bool {
    let Some((local, domain)) = email.split_once('@') else {
        return false;
    };
    email.len() <= 254
        && !local.is_empty()
        && local.len() <= 64
        && !local.starts_with('.')
        && !local.ends_with('.')
        && !local.contains("..")
        && local
            .chars()
            .all(|c| c.is_alphanumeric() || ".!$&'*+-=_^{}|~".contains(c))
        && domain.contains('.')
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.chars().all(|c| c.is_alphanumeric() || c == '-')
        })
}

pub(super) fn valid_phone(phone: &str) -> bool {
    phone.len() <= 40
        && (6..=15).contains(&phone.bytes().filter(u8::is_ascii_digit).count())
        && phone
            .strip_prefix('+')
            .unwrap_or(phone)
            .chars()
            .all(|c| c.is_ascii_digit() || " ()-./".contains(c))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn older_registers_have_no_tenancies() {
        let reg: Register =
            serde_json::from_str(r#"{"units":[],"tasks":[],"baseline":null}"#).unwrap();
        assert!(reg.tenancies.is_empty());
    }

    #[test]
    fn mixed_erase_and_edit_requests_are_rejected() {
        let both = json!({
            "id": 1, "remove": true, "unit": "A-01", "name": "Example",
            "phone": "", "email": "", "start": "2027-03-01", "end": ""
        });
        assert!(serde_json::from_value::<TenancyInput>(both).is_err());
        assert!(serde_json::from_value::<TenancyInput>(json!({"remove":true})).is_err());
    }

    #[test]
    fn inclusive_dates_survive_round_trip() {
        let mut reg = Register {
            units: domain::parse_roll(include_str!("../../../samples/rent-roll.csv")).unwrap(),
            ..Register::default()
        };
        let input = |start: &str, end: &str| {
            serde_json::from_value::<TenancyInput>(json!({
                "unit": "A-01", "name": "Example", "phone": "", "email": "",
                "start": start, "end": end
            }))
            .unwrap()
        };
        apply(&mut reg, input("2028-02-29", "2028-02-29")).unwrap();
        let mut restored = serde_json::from_value::<Register>(json!(reg)).unwrap();
        for (start, end) in [
            ("2028-02-28", "2028-02-29"),
            ("2028-02-29", ""),
            ("2028-02-28", "2028-03-01"),
        ] {
            assert!(apply(&mut restored, input(start, end)).is_err());
        }
        assert_eq!(restored.tenancies.len(), 1);
        apply(&mut restored, input("2028-02-01", "2028-02-28")).unwrap();
        apply(&mut restored, input("2028-03-01", "")).unwrap();
        assert_eq!(restored.tenancies.len(), 3);
    }
}
