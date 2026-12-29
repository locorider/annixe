use super::*;
use axum::extract::Query;
use uuid::Uuid;

type Event = (
    String,
    Uuid,
    String,
    Uuid,
    Uuid,
    String,
    Option<i64>,
    Option<i64>,
    bool,
);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AuditFilter {
    changed: Option<bool>,
    actor: Option<Uuid>,
    through: Option<i64>,
    before: Option<i64>,
    limit: Option<u16>,
    #[serde(default)]
    export: bool,
}

pub async fn audit(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    Query(filter): Query<AuditFilter>,
) -> Result<Response> {
    let mut db = Session::begin(app, access).await?;
    db.owner()?;
    let property = db.property(pid).await?;
    if !property.full {
        return Err(Error::Forbidden);
    }
    let max = if filter.export { 500 } else { 100 };
    let limit = filter.limit.unwrap_or(if filter.export { max } else { 20 });
    if !(1..=max).contains(&limit)
        || filter.before.is_some_and(|seq| seq <= 0)
        || filter.through.is_some_and(|seq| seq < 0)
    {
        return Err(Error::Invalid("Check the event cursor and page size."));
    }
    // Pin the first snapshot so reading or exporting it cannot add events to later pages.
    let head = sqlx::query_scalar::<_, i64>(
        "SELECT coalesce(max(seq),0) FROM hf.events WHERE tenant=$1 AND property_id=$2",
    )
    .bind(db.tenant)
    .bind(pid)
    .fetch_one(&mut *db.tx)
    .await?;
    let through = filter.through.unwrap_or(head).min(head);
    let mut rows = sqlx::query_as::<_, Event>(
        "SELECT seq::text AS seq_text, event_id,
                to_char(at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'),
                actor_id, request_id, action, object_id, version, changed
         FROM hf.events
         WHERE tenant=$1 AND property_id=$2 AND seq<=$3
           AND ($4::bigint IS NULL OR seq<$4)
           AND ($5::boolean IS NULL OR changed=$5)
           AND ($6::uuid IS NULL OR actor_id=$6)
         ORDER BY seq DESC LIMIT $7",
    )
    .bind(db.tenant)
    .bind(pid)
    .bind(through)
    .bind(filter.before)
    .bind(filter.changed)
    .bind(filter.actor)
    .bind(i64::from(limit) + 1)
    .fetch_all(&mut *db.tx)
    .await?;
    let more = rows.len() > usize::from(limit);
    rows.truncate(usize::from(limit));
    let next_before = rows.last().filter(|_| more).map(|row| &row.0);
    let events: Vec<_> = rows
        .iter()
        .map(
            |(seq, id, at, actor, request, action, object, version, changed)| {
                json!({"seq":seq,"event_id":id,"at":at,"actor_id":actor,"request_id":request,
               "action":action,"object_id":object,"version":version,"changed":changed})
            },
        )
        .collect();
    let page = json!({
        "property_id": pid, "through": through.to_string(),
        "changed": filter.changed, "actor": filter.actor,
        "events": events, "next_before": next_before
    });
    let (action, response) = if filter.export {
        let body = serde_json::to_vec(&page).map_err(|_| Error::Internal)?;
        (
            "Exported audit events",
            attachment(body, format!("annixe-{pid}-audit.json"), "application/json"),
        )
    } else {
        ("Viewed audit events", Json(page).into_response())
    };
    db.finish(action, Some(pid), None, Some(property.version), false)
        .await?;
    Ok(response)
}
