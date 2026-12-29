use super::*;
use crate::store::{Baseline, Task, timestamp};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, untagged)]
pub enum Work {
    Create {
        title: String,
        #[serde(default)]
        unit: String,
        assignee: String,
        due: String,
    },
    Resolve {
        id: i64,
        done: bool,
        note: String,
    },
}

pub async fn task(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    Json(input): Json<Work>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    let p = db.edit(pid).await?;
    let mut reg = db.register(pid).await?;
    let (id, action) = match input {
        Work::Create {
            title,
            unit,
            assignee,
            due,
        } => {
            if reg.tasks.len() >= 2000 {
                return Err(Error::Invalid(
                    "This register has reached its follow-up limit.",
                ));
            }
            let id = new_id();
            reg.tasks.push(Task {
                id,
                title: required(&title, 200)?,
                unit: reg.unit(&unit, false)?,
                assignee: required(&assignee, 120)?,
                due: date(&due)?,
                done: false,
                note: String::new(),
            });
            (id, "Opened follow-up")
        }
        Work::Resolve { id, done, note } => {
            let task = reg
                .tasks
                .iter_mut()
                .find(|t| t.id == id)
                .ok_or(Error::Missing)?;
            task.done = done;
            task.note = required(&note, 500)?;
            (
                id,
                if done {
                    "Closed follow-up"
                } else {
                    "Reopened follow-up"
                },
            )
        }
    };
    db.save(pid, &reg).await?;
    db.changed(action, &p, Some(id)).await?;
    Ok(Json(json!({"id":id})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Empty {}

pub async fn baseline(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    Json(_): Json<Empty>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    let p = db.edit(pid).await?;
    let mut reg = db.register(pid).await?;
    if reg.units.is_empty() {
        return Err(Error::Invalid("Import a rent roll first."));
    }
    let grid = db.grid(pid, &reg.units).await?;
    reg.baseline = Some(Baseline {
        at: timestamp(OffsetDateTime::now_utc()),
        version: p.version - 1,
        units: domain::baseline_rows(&grid),
    });
    db.save(pid, &reg).await?;
    db.changed("Saved comparison", &p, None).await?;
    Ok(Json(json!({"ok":true})))
}
