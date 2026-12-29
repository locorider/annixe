mod audit;
pub use audit::*;
mod building;
mod mail;
mod services;
pub use mail::*;
pub use services::*;
mod connectors;
mod workflows;
pub use workflows::*;
mod accounting;
mod documents;
mod exchange;
mod finance;
mod mapping;
pub use accounting::*;
mod forecast;
pub use forecast::*;
mod maintenance;
mod ollama;
mod portfolio;
mod reviews;
mod tenancies;
pub use building::*;
pub use documents::*;
pub use finance::*;
pub use maintenance::*;
pub use portfolio::*;
pub use reviews::*;
pub use tenancies::*;

use axum::{
    Extension, Json,
    extract::{Path, State},
    http::header,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};
use time::{Date, OffsetDateTime, macros::format_description};

use crate::{
    Access, App, domain,
    error::{Error, Result},
    store::{Header, Register, Session, new_id},
};

type Reply = Result<Json<Value>>;

fn required(input: &str, max: usize) -> Result<String> {
    let text = input.trim();
    if text.is_empty()
        || text.chars().count() > max
        || text
            .chars()
            .any(|c| c.is_control() && c != '\n' && c != '\r')
    {
        return Err(Error::Invalid(
            "Check the length and contents of the required fields.",
        ));
    }
    Ok(text.to_string())
}

fn date(input: &str) -> Result<String> {
    let parsed = Date::parse(input, format_description!("[year]-[month]-[day]"))
        .map_err(|_| Error::Invalid("Enter a valid calendar date."))?;
    if input.len() != 10 || parsed.to_string() != input || input.starts_with("0000") {
        return Err(Error::Invalid("Use YYYY-MM-DD for dates."));
    }
    Ok(input.to_owned())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    property_id: Option<i64>,
}

pub async fn state(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    axum::extract::Query(selection): axum::extract::Query<Selection>,
) -> Reply {
    let expires = access.user.expires;
    let mut db = Session::begin(app, access).await?;
    let listings = sqlx::query_as::<_, (i64, Vec<u8>, bool, i64)>(
        "SELECT p.id, p.header, hf.full_access(p.id),
         (SELECT count(*) FROM hf.documents d WHERE d.tenant=p.tenant AND d.property_id=p.id)
         FROM hf.properties p WHERE p.tenant=$1 ORDER BY p.created,p.id",
    )
    .bind(db.tenant)
    .fetch_all(&mut *db.tx)
    .await?;
    let requested = selection
        .property_id
        .or_else(|| listings.first().map(|listing| listing.0));
    let mut portfolio = Vec::with_capacity(listings.len());
    for (id, data, full, count) in listings {
        let header: Header = db.app.vault.decode(db.location(id, "header", id), data)?;
        portfolio.push(json!({
            "id": id, "name":header.name, "city":header.city,
            "owner": if full {header.owner} else {String::new()},
            "manager": if full {header.manager} else {String::new()},
            "access": if full {db.role.as_str()} else {"documents"},
            "document_count":count
        }));
    }
    let mut data = json!({"role":db.role, "expires_at":expires,
        "categories":domain::CATEGORIES, "today":OffsetDateTime::now_utc().date().to_string(),
        "settings":{"mode":"offline","provider":"Offline","local_model":ollama::model(),"pdf":pdf_capabilities(),"embeddings":"Local terms and multilingual concept vectors"}});
    data["portfolio"] = Value::Array(portfolio);
    let mut properties = Vec::new();
    let mut version = None;
    if let Some(pid) = requested {
        let p = db.property(pid).await?;
        version = Some(p.version);
        properties.push(db.snapshot(p).await?);
    }
    data["properties"] = Value::Array(properties);
    db.finish("Opened portfolio", requested, None, version, false)
        .await?;
    Ok(Json(data))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Create {
    name: String,
    owner: String,
    manager: String,
    city: String,
    #[serde(default)]
    roll: String,
}

pub async fn create(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Json(input): Json<Create>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    db.owner()?;
    let header = Header {
        name: required(&input.name, 120)?,
        city: required(&input.city, 120)?,
        manager: required(&input.manager, 120)?,
        owner: required(&input.owner, 120)?,
    };
    let mut register = Register::default();
    if !input.roll.trim().is_empty() {
        register.units = domain::parse_roll(&input.roll)?;
    }
    let pid = new_id();
    let header = db
        .app
        .vault
        .encode(db.location(pid, "header", pid), &header)?;
    let register = db
        .app
        .vault
        .encode(db.location(pid, "register", pid), &register)?;
    sqlx::query("INSERT INTO hf.properties(tenant,id,header) VALUES ($1,$2,$3)")
        .bind(db.tenant)
        .bind(pid)
        .bind(header)
        .execute(&mut *db.tx)
        .await?;
    sqlx::query("INSERT INTO hf.registers(tenant,property_id,data) VALUES ($1,$2,$3)")
        .bind(db.tenant)
        .bind(pid)
        .bind(register)
        .execute(&mut *db.tx)
        .await?;
    db.finish("Created property", Some(pid), None, Some(1), true)
        .await?;
    Ok(Json(json!({"id":pid})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Roll {
    roll: String,
}

pub async fn roll(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    Json(input): Json<Roll>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    db.owner()?;
    let p = db.edit(pid).await?;
    let mut reg = db.register(pid).await?;
    reg.units = domain::parse_roll(&input.roll)?;
    db.save(pid, &reg).await?;
    db.changed("Replaced rent roll", &p, None).await?;
    Ok(Json(json!({"ok":true})))
}

fn attachment(data: Vec<u8>, name: String, content_type: &'static str) -> Response {
    (
        [
            (header::CONTENT_TYPE, content_type.to_owned()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{name}\""),
            ),
        ],
        data,
    )
        .into_response()
}

pub async fn export(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path((pid, kind)): Path<(i64, String)>,
) -> Result<Response> {
    let mut db = Session::begin(app, access).await?;
    db.owner()?;
    let property = db.property(pid).await?;
    let version = property.version;
    let snapshot = db.snapshot(property).await?;
    let (data, ext, mime, action) = match kind.as_str() {
        "record" => (
            serde_json::to_vec(
                &json!({"as_of":OffsetDateTime::now_utc().date().to_string(),"property":snapshot}),
            )
            .map_err(|_| Error::Internal)?,
            "json",
            "application/json",
            "Exported review record",
        ),
        "report" | "roll" => (
            domain::export_csv(&snapshot, &kind)?,
            "csv",
            "text/csv; charset=utf-8",
            if kind == "roll" {
                "Exported rent roll"
            } else {
                "Exported unit report"
            },
        ),
        _ => return Err(Error::Missing),
    };
    db.finish(action, Some(pid), None, Some(version), false)
        .await?;
    Ok(attachment(
        data,
        format!("housefile-{pid}-{kind}.{ext}"),
        mime,
    ))
}
