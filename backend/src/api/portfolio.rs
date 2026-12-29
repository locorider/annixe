use super::*;

const ACTION: &str = "Compared property";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Comparison {
    ids: Vec<i64>,
}

pub async fn compare(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Json(Comparison { ids }): Json<Comparison>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    if !(1..=6).contains(&ids.len())
        || ids
            .iter()
            .enumerate()
            .any(|(i, id)| *id <= 0 || ids[..i].contains(id))
    {
        return Err(Error::Invalid("Select one to six different properties."));
    }

    let mut properties = Vec::with_capacity(ids.len());
    for id in ids {
        let property = db.property(id).await?;
        if !property.full {
            return Err(Error::Forbidden);
        }
        properties.push(property);
    }

    let mut summaries = Vec::with_capacity(properties.len());
    for p in &properties {
        let register = db.register(p.id).await?;
        let rows = db.grid(p.id, &register.units).await?;
        let flagged = rows
            .iter()
            .filter(|row| {
                row["issues"]
                    .as_array()
                    .is_some_and(|issues| !issues.is_empty())
            })
            .count();
        let monthly = register.units.iter().try_fold(0_i64, |sum, unit| {
            let amount = domain::cents(&unit.expected).map_err(|_| Error::Internal)?;
            sum.checked_add(amount).ok_or(Error::Internal)
        })?;
        summaries.push(json!({
            "id": p.id,
            "units": register.units.len(),
            "flagged": flagged,
            "monthly_chf": domain::chf(monthly),
            "open_tasks": register.tasks.iter().filter(|task| !task.done).count()
        }));
    }

    // Session::finish checks expiry and commits all read events together.
    let (last, prior) = properties.split_last().ok_or(Error::Internal)?;
    for p in prior {
        sqlx::query(
            "INSERT INTO hf.audit(action,property_id,version,changed) VALUES ($1,$2,$3,false)",
        )
        .bind(ACTION)
        .bind(p.id)
        .bind(p.version)
        .execute(&mut *db.tx)
        .await?;
    }
    db.finish(ACTION, Some(last.id), None, Some(last.version), false)
        .await?;
    Ok(Json(json!({"summaries": summaries})))
}
