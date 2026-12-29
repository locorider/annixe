use super::*;
use crate::store::{Task, timestamp};
use serde::Serialize;
use std::collections::BTreeSet;
use time::Duration;
use uuid::Uuid;

#[derive(Default, Serialize, Deserialize)]
pub struct Workflows {
    saved: Vec<Saved>,
    runs: Vec<Run>,
}

#[derive(Serialize, Deserialize)]
struct Saved {
    id: i64,
    recipe: Recipe,
    last_daily: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Recipe {
    name: String,
    daily: bool,
    rule: String,
    days: u16,
    scope: String,
    steps: Vec<Step>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum Step {
    Task {
        title: String,
        assignee: String,
        due: u16,
    },
    Brief,
    Ai {
        connector: String,
        purpose: String,
    },
    Webhook {
        connector: String,
    },
}
impl Step {
    fn connection(&self) -> Option<(&str, &str, &str)> {
        match self {
            Self::Ai { connector, purpose } => Some((connector, "ai", purpose)),
            Self::Webhook { connector } => Some((connector, "webhook", "review")),
            _ => None,
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Run {
    id: i64,
    at: String,
    recipe: Recipe,
    trigger: String,
    status: String,
    units: Vec<String>,
    created: usize,
    skipped: usize,
    brief: String,
    destination: Option<Value>,
    output: String,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Save { id: Option<i64>, recipe: Recipe },
    Remove { id: i64 },
    Preview { recipe: Recipe },
    Test(Box<TestCase>),
    Run { recipe: Recipe, ticket: String },
    Daily { id: i64 },
    Acknowledge { id: i64 },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TestCase {
    id: Option<i64>,
    recipe: Option<Recipe>,
    expected_units: Vec<String>,
    expected_created: Option<usize>,
    expected_skipped: Option<usize>,
    as_of: Option<String>,
}

fn expected_units(case: &TestCase) -> Result<BTreeSet<String>> {
    if case.expected_units.len() > 200
        || case.expected_created.is_some_and(|n| n > 200)
        || case.expected_skipped.is_some_and(|n| n > 200)
    {
        return Err(Error::Invalid("Expect at most 200 units or follow-ups."));
    }
    let mut units = BTreeSet::new();
    for code in &case.expected_units {
        let unit = code.trim().to_uppercase();
        if !domain::valid_unit(&unit) || !units.insert(unit) {
            return Err(Error::Invalid(
                "Use valid unit codes and list each one only once.",
            ));
        }
    }
    Ok(units)
}

fn validate(r: &mut Recipe, tenant: Uuid) -> Result<()> {
    r.name = required(&r.name, 80)?;
    if !matches!(
        r.rule.as_str(),
        "lease_end" | "vacancy" | "unknown" | "overdue" | "repair" | "mismatch" | "missing"
    ) || !matches!(r.scope.as_str(), "all" | "rented" | "unknown" | "vacant")
        || r.days > 365
        || (r.rule != "lease_end" && r.days != 0)
    {
        return Err(Error::Invalid(
            "Check the condition, days and occupancy filter.",
        ));
    }
    let count = r.steps.len();
    if !(1..=3).contains(&count) {
        return Err(Error::Invalid("Choose between one and three steps."));
    }
    let mut brief = false;
    let mut task = false;
    for (i, step) in r.steps.iter_mut().enumerate() {
        match step {
            Step::Task {
                title,
                assignee,
                due,
            } if !task && *due <= 365 => {
                task = true;
                *title = required(title, 140)?;
                *assignee = required(assignee, 100)?;
            }
            Step::Brief if !brief => brief = true,
            _ => {
                let Some((id, kind, purpose)) = step.connection() else {
                    return Err(Error::Invalid(
                        "Choose each action once and use a deadline within 365 days.",
                    ));
                };
                if i + 1 != count
                    || r.daily
                    || !matches!(purpose, "review" | "summary" | "checklist")
                {
                    return Err(Error::Invalid(
                        "Place one connection last and run it manually.",
                    ));
                }
                connectors::binding(tenant, id, kind)?;
            }
        }
    }
    Ok(())
}

fn catalog(tenant: Uuid) -> Vec<Value> {
    let mut entries = connectors::catalog(tenant);
    for c in &mut entries {
        if let Some(obj) = c.as_object_mut() {
            obj.remove("binding");
        }
    }
    entries
}

pub async fn workflows(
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
    let w = db.register(pid).await?.workflows;
    let data = json!({"version":property.version,"today":OffsetDateTime::now_utc().date().to_string(),"saved":w.saved,"runs":w.runs,"connectors":catalog(db.tenant)});
    db.finish(
        "Opened workflows",
        Some(pid),
        None,
        Some(property.version),
        false,
    )
    .await?;
    Ok(Json(data))
}

async fn matches(
    db: &mut Session,
    pid: i64,
    reg: &Register,
    r: &Recipe,
    day: Date,
) -> Result<Vec<String>> {
    let today = day.to_string();
    let last = (day + Duration::days(i64::from(r.days))).to_string();
    let mut chosen = BTreeSet::new();
    if r.rule == "overdue" {
        let statement = reg.finance.statement(day);
        for entry in statement["ledger"].as_array().ok_or(Error::Internal)? {
            if entry["remaining_cents"].as_i64().is_some_and(|n| n > 0)
                && entry["date"].as_str().is_some_and(|d| d < today.as_str())
            {
                chosen.insert(entry["unit"].as_str().ok_or(Error::Internal)?.to_owned());
            }
        }
    } else if r.rule == "repair" {
        chosen.extend(reg.maintenance.open_units().into_iter().map(str::to_string));
    } else if matches!(r.rule.as_str(), "mismatch" | "missing") {
        for row in db.grid(pid, &reg.units).await? {
            if (r.rule == "mismatch" && row["status"] == "Mismatch")
                || (r.rule == "missing"
                    && row["issues"].as_array().is_some_and(|a| {
                        a.iter()
                            .any(|s| s.as_str().is_some_and(|x| x.ends_with(" · Missing")))
                    }))
            {
                chosen.insert(row["unit"].as_str().ok_or(Error::Internal)?.to_owned());
            }
        }
    }
    let mut selected = Vec::new();
    for unit in building::inventory(reg, &today, true) {
        let code = unit["unit"].as_str().ok_or(Error::Internal)?;
        let mut status = unit["status"].as_str().ok_or(Error::Internal)?;
        if status == "vacant" {
            let since = unit["plan"]["vacant_since"]
                .as_str()
                .ok_or(Error::Internal)?;
            if since > today.as_str()
                || reg.tenancies.iter().any(|lease| {
                    lease.unit == code
                        && lease.start <= today
                        && (lease.end.is_empty() || lease.end.as_str() >= since)
                })
            {
                status = "unknown";
            }
        }
        if r.scope != "all" && status != r.scope {
            continue;
        }
        let hit = match r.rule.as_str() {
            "vacancy" => status == "vacant",
            "unknown" => status == "unknown",
            "lease_end" => unit["current"]["end"]
                .as_str()
                .is_some_and(|d| !d.is_empty() && d <= last.as_str()),
            _ => chosen.contains(code),
        };
        if hit {
            selected.push(code.to_owned());
        }
    }
    selected.sort();
    if selected.len() > 200 {
        return Err(Error::Invalid("Narrow the filter to 200 units or fewer."));
    }
    Ok(selected)
}

fn label(rule: &str) -> &'static str {
    match rule {
        "vacancy" => "Confirmed vacancy",
        "unknown" => "Unconfirmed occupancy",
        "lease_end" => "Lease ending",
        "overdue" => "Overdue rent",
        "repair" => "Open repair",
        "mismatch" => "Rent discrepancy",
        _ => "Missing evidence",
    }
}

fn prepare(
    tasks: &[Task],
    recipe: Recipe,
    units: Vec<String>,
    now: OffsetDateTime,
    tenant: Uuid,
    daily: bool,
) -> Result<(Run, Vec<Task>, Value)> {
    let mut run = Run {
        id: new_id(),
        at: timestamp(now),
        recipe,
        units,
        trigger: if daily { "daily" } else { "manual" }.into(),
        status: "completed".into(),
        created: 0,
        skipped: 0,
        brief: String::new(),
        destination: None,
        output: String::new(),
    };
    let mut additions = Vec::new();
    let mut payload = Value::Null;
    let today = now.date();
    if run.units.is_empty() {
        run.status = "empty".into();
    }
    for step in &run.recipe.steps {
        match step {
            Step::Task {
                title,
                assignee,
                due,
            } => {
                let due = (today + Duration::days(i64::from(*due))).to_string();
                for unit in &run.units {
                    if tasks
                        .iter()
                        .any(|t| !t.done && t.unit == *unit && t.title == *title)
                    {
                        run.skipped += 1;
                        continue;
                    }
                    additions.push(Task {
                        id: new_id(),
                        unit: unit.clone(),
                        title: title.clone(),
                        assignee: assignee.clone(),
                        due: due.clone(),
                        note: String::new(),
                        done: false,
                    });
                }
                run.created = additions.len();
                if tasks.len() + run.created > 2000 {
                    return Err(Error::Invalid("This would exceed the follow-up limit."));
                }
            }
            Step::Brief if !run.units.is_empty() => {
                run.brief = format!(
                    "{} · {} · {}\n{}",
                    label(&run.recipe.rule),
                    today,
                    if run.units.len() == 1 {
                        "1 unit".to_owned()
                    } else {
                        format!("{} units", run.units.len())
                    },
                    run.units.join(", ")
                );
                if run.created + run.skipped > 0 {
                    run.brief.push_str(&format!(
                        "\nFollow-ups created in this run · {}\nAlready open · {}",
                        run.created, run.skipped
                    ));
                }
            }
            Step::Brief => {}
            _ => {
                let (id, kind, purpose) = step.connection().ok_or(Error::Internal)?;
                let dest = catalog(tenant)
                    .into_iter()
                    .find(|c| c["id"] == id && c["kind"] == kind)
                    .ok_or(Error::Invalid("Connection unavailable."))?;
                run.destination = Some(dest);
                if !run.units.is_empty() {
                    run.status = "pending".into();
                    payload = json!({"rule":run.recipe.rule,"scope":run.recipe.scope,"days":run.recipe.days,
                        "as_of":today.to_string(),"units":run.units,"purpose":purpose});
                }
            }
        }
    }
    Ok((run, additions, payload))
}

#[derive(Serialize, Deserialize, PartialEq)]
struct Review {
    digest: String,
    expires: i64,
}

fn review(db: &Session, actor: &str, run: &Run, day: Date) -> Result<Review> {
    use aws_lc_rs::digest::{SHA256, digest};
    let binding = run
        .recipe
        .steps
        .last()
        .and_then(Step::connection)
        .map(|(id, kind, _)| connectors::binding(db.tenant, id, kind))
        .transpose()?;
    let bytes = serde_json::to_vec(&(
        actor,
        db.revision,
        day.to_string(),
        &run.recipe,
        &run.units,
        binding,
    ))
    .map_err(|_| Error::Internal)?;
    Ok(Review {
        digest: hex::encode(digest(&SHA256, &bytes)),
        expires: 0,
    })
}

pub async fn workflow(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    Json(cmd): Json<Command>,
) -> Reply {
    let mut db = Session::begin(app.clone(), access.clone()).await?;
    db.owner()?;
    let preview = matches!(cmd, Command::Preview { .. } | Command::Test(_));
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
    let w = &mut reg.workflows;
    let tenant = db.tenant;
    let now = OffsetDateTime::now_utc();
    let today = now.date().to_string();
    let (mut recipe, ticket, daily) = match cmd {
        Command::Test(case) => {
            let expected = expected_units(&case)?;
            let mut recipe = match (case.id, case.recipe) {
                (Some(id), None) => w
                    .saved
                    .iter()
                    .find(|s| s.id == id)
                    .ok_or(Error::Missing)?
                    .recipe
                    .clone(),
                (None, Some(recipe)) => recipe,
                _ => {
                    return Err(Error::Invalid(
                        "Choose a saved workflow or provide one draft.",
                    ));
                }
            };
            validate(&mut recipe, tenant)?;
            let day = match case.as_of {
                None => now.date(),
                Some(day) => {
                    date(&day)?;
                    Date::parse(&day, format_description!("[year]-[month]-[day]"))
                        .ok()
                        .filter(|d| (2..=9998).contains(&d.year()))
                        .ok_or(Error::Invalid("Choose a test year from 0002 through 9998."))?
                }
            };
            let units = matches(&mut db, pid, &reg, &recipe, day).await?;
            let actual: BTreeSet<_> = units.iter().cloned().collect();
            let (run, tasks, payload) = prepare(
                &reg.tasks,
                recipe,
                units,
                now.replace_date(day),
                tenant,
                false,
            )?;
            let passed = expected == actual
                && case.expected_created.is_none_or(|n| n == run.created)
                && case.expected_skipped.is_none_or(|n| n == run.skipped);
            let result = json!({
                "as_of":day.to_string(), "passed":passed, "expected_units":expected,
                "missing":expected.difference(&actual).collect::<Vec<_>>(),
                "unexpected":actual.difference(&expected).collect::<Vec<_>>(),
                "expected_created":case.expected_created, "expected_skipped":case.expected_skipped,
                "run":{"recipe":run.recipe,"units":run.units,"created":run.created,
                    "skipped":run.skipped,"brief":run.brief,"destination":run.destination},
                "tasks":tasks.iter().map(|t|json!({"unit":t.unit,"due":t.due})).collect::<Vec<_>>(),
                "payload":payload
            });
            db.finish(
                if passed {
                    "Workflow test passed"
                } else {
                    "Workflow test failed"
                },
                Some(pid),
                case.id,
                Some(p.version),
                false,
            )
            .await?;
            return Ok(Json(result));
        }
        Command::Save { id, mut recipe } => {
            validate(&mut recipe, tenant)?;
            if w.saved.iter().any(|s| {
                Some(s.id) != id && s.recipe.name.to_lowercase() == recipe.name.to_lowercase()
            }) {
                return Err(Error::Invalid("Use a different workflow name."));
            }
            let id = if let Some(id) = id {
                w.saved
                    .iter_mut()
                    .find(|s| s.id == id)
                    .ok_or(Error::Missing)?
                    .recipe = recipe;
                id
            } else {
                if w.saved.len() >= 50 {
                    return Err(Error::Invalid("Remove a saved workflow first."));
                }
                let id = new_id();
                w.saved.push(Saved {
                    id,
                    recipe,
                    last_daily: None,
                });
                id
            };
            db.save(pid, &reg).await?;
            db.changed("Saved workflow", &p, Some(id)).await?;
            return Ok(Json(json!({"id":id})));
        }
        Command::Remove { id } => {
            let index = w
                .saved
                .iter()
                .position(|s| s.id == id)
                .ok_or(Error::Missing)?;
            w.saved.remove(index);
            db.save(pid, &reg).await?;
            db.changed("Removed workflow", &p, Some(id)).await?;
            return Ok(Json(json!({"ok":true})));
        }
        Command::Acknowledge { id } => {
            let run = w
                .runs
                .iter_mut()
                .find(|r| r.id == id)
                .ok_or(Error::Missing)?;
            if !matches!(run.status.as_str(), "uncertain" | "pending") {
                return Err(Error::Invalid("Only unresolved deliveries need review."));
            }
            if run.status == "pending" && run.at > timestamp(now - Duration::seconds(30)) {
                return Err(Error::Invalid(
                    "Wait 30 seconds and reopen run history to check the result.",
                ));
            }
            run.status = "reviewed".into();
            db.save(pid, &reg).await?;
            db.changed("Reviewed uncertain workflow delivery", &p, Some(id))
                .await?;
            return Ok(Json(json!({"ok":true})));
        }
        Command::Daily { id } => {
            let saved = w
                .saved
                .iter_mut()
                .find(|s| s.id == id && s.recipe.daily)
                .ok_or(Error::Missing)?;
            if saved.last_daily.as_ref() == Some(&today) {
                return Err(Error::Invalid("Already checked today."));
            }
            saved.last_daily = Some(today);
            (saved.recipe.clone(), None, true)
        }
        Command::Preview { recipe } => (recipe, None, false),
        Command::Run { recipe, ticket } => (recipe, Some(ticket), false),
    };
    validate(&mut recipe, tenant)?;
    let units = matches(&mut db, pid, &reg, &recipe, now.date()).await?;
    let (run, tasks, payload) = prepare(&reg.tasks, recipe, units, now, tenant, daily)?;
    let location = db.location(pid, "workflow-preview", pid);
    if !daily {
        let mut proof = review(&db, &access.user.subject, &run, now.date())?;
        if preview {
            proof.expires = now.unix_timestamp() + 300;
            let token = hex::encode(db.app.vault.encode(location, &proof)?);
            let data = json!({"ticket":token,"run":run,"payload":payload,
                "tasks":tasks.iter().map(|t|json!({"unit":t.unit,"due":t.due})).collect::<Vec<_>>()});
            db.finish(
                "Previewed workflow",
                Some(pid),
                None,
                Some(p.version),
                false,
            )
            .await?;
            return Ok(Json(data));
        }
        let ticket = ticket.ok_or(Error::Stale)?;
        if ticket.len() > 512 {
            return Err(Error::Stale);
        }
        let reviewed: Review = db
            .app
            .vault
            .decode(location, hex::decode(ticket).map_err(|_| Error::Stale)?)
            .map_err(|_| Error::Stale)?;
        if reviewed.digest != proof.digest || reviewed.expires <= now.unix_timestamp() {
            return Err(Error::Stale);
        }
    }
    let id = run.id;
    let pending = run.status == "pending";
    let w = &mut reg.workflows;
    if pending
        && w.runs.iter().any(|prior| {
            matches!(prior.status.as_str(), "uncertain" | "pending")
                && prior.destination.as_ref().map(|d| &d["id"])
                    == run.destination.as_ref().map(|d| &d["id"])
        })
    {
        return Err(Error::Invalid(
            "Check the last delivery to this connection in Run history before continuing.",
        ));
    }
    if w.runs.len() >= 40 {
        let ix = w
            .runs
            .iter()
            .rposition(|r| !matches!(r.status.as_str(), "pending" | "uncertain"))
            .ok_or(Error::Invalid("Review unresolved deliveries first."))?;
        w.runs.remove(ix);
    }
    reg.tasks.extend(tasks);
    w.runs.insert(0, run);
    let run = &reg.workflows.runs[0];
    // Persist intent before making a request. A timeout leaves a reviewable record.
    db.save(pid, &reg).await?;
    db.changed(
        if pending {
            "Started workflow delivery"
        } else {
            "Ran workflow"
        },
        &p,
        Some(id),
    )
    .await?;
    if !pending {
        return Ok(Json(json!({"run":run})));
    }
    let (connector, kind, _) = run
        .recipe
        .steps
        .last()
        .and_then(Step::connection)
        .ok_or(Error::Internal)?;
    let key = format!("annixe-{id}");
    let result = connectors::execute(tenant, connector, kind, &key, &payload).await;

    // Recheck the owner and merge the result into the latest register without repeating the send.
    let mut db = Session::begin(app, access).await?;
    db.owner()?;
    db.revision = Some(db.property(pid).await?.version);
    let p = db.edit(pid).await?;
    let mut reg = db.register(pid).await?;
    let record = reg
        .workflows
        .runs
        .iter_mut()
        .find(|r| r.id == id && r.status == "pending")
        .ok_or(Error::Stale)?;
    if let Ok(text) = result {
        record.status = "completed".into();
        record.output = text;
    } else {
        record.status = "uncertain".into();
    }
    let response = json!({"run":record});
    db.save(pid, &reg).await?;
    db.changed("Recorded workflow delivery result", &p, Some(id))
        .await?;
    Ok(Json(response))
}
