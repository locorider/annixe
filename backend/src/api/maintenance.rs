use super::*;
use crate::{identity::Principal, single, store::timestamp, vault::Location};
use aws_lc_rs::digest::{SHA256, digest};
use axum::http::HeaderMap;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

// The authenticated envelope supplies the routing context before any database access.
const INVITE: Location = Location(Uuid::nil(), 0, "resident-v1", 0);
const MAX_BYTES: usize = 6 * 1024 * 1024;

#[derive(Serialize, Deserialize, Default)]
pub struct Maintenance {
    cases: Vec<Repair>,
    grants: Vec<Grant>,
}

#[derive(Serialize, Deserialize)]
struct Grant {
    tenancy: i64,
    expires: i64,
    fingerprint: String,
    sequence: i64,
    files: Vec<i64>,
}

#[derive(Serialize, Deserialize)]
struct Invitation {
    tenant: Uuid,
    issuer: String,
    pid: i64,
    tenancy: i64,
    expires: i64,
}

#[derive(Serialize, Deserialize)]
struct Repair {
    id: i64,
    unit: String,
    tenancy: Option<i64>,
    title: String,
    status: String,
    assignee: String,
    due: String,
    quotes: Vec<Quote>,
    accepted: Option<i64>,
    history: Vec<Event>,
}

#[derive(Serialize, Deserialize)]
struct Quote {
    id: i64,
    contractor: String,
    amount: String,
}

#[derive(Serialize, Deserialize)]
struct Event {
    at: String,
    kind: String,
    text: String,
    photo: Option<Photo>,
    public: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Photo {
    width: usize,
    height: usize,
    pixels: String,
}

impl Photo {
    fn validate(&self) -> Result<()> {
        // Only a bounded grid of RGB pixels ever reaches the register.
        if !(1..=320).contains(&self.width)
            || !(1..=320).contains(&self.height)
            || self.width * self.height > 320 * 240
            || self.pixels.len() != self.width * self.height * 6
            || !self.pixels.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err(Error::Invalid("Use a smaller photo."));
        }
        Ok(())
    }
}

impl Repair {
    fn log(&mut self, kind: &str, text: String, photo: Option<Photo>, public: bool) -> Result<()> {
        if let Some(image) = &photo {
            image.validate()?;
        }
        self.history.push(Event {
            at: timestamp(OffsetDateTime::now_utc()),
            kind: kind.into(),
            text,
            photo,
            public,
        });
        Ok(())
    }

    fn open(&self) -> Result<()> {
        if self.status == "Completed" {
            return Err(Error::Invalid("Reopen the repair first."));
        }
        Ok(())
    }
}

impl Maintenance {
    pub(super) fn open_units(&self) -> BTreeSet<&str> {
        self.cases
            .iter()
            .filter(|r| r.status != "Completed")
            .map(|r| r.unit.as_str())
            .collect()
    }

    pub(crate) fn withdraw(&mut self, did: i64) -> bool {
        let mut changed = false;
        for grant in &mut self.grants {
            let before = grant.files.len();
            grant.files.retain(|id| *id != did);
            changed |= grant.files.len() != before;
        }
        changed
    }

    pub fn revoke(&mut self, tenancy: i64) {
        self.grants.retain(|g| g.tenancy != tenancy);
    }

    fn repair(&mut self, id: i64) -> Result<&mut Repair> {
        self.cases
            .iter_mut()
            .find(|c| c.id == id)
            .ok_or(Error::Missing)
    }

    fn create(
        &mut self,
        unit: String,
        tenancy: Option<i64>,
        title: &str,
        details: &str,
        photo: Option<Photo>,
        resident: bool,
    ) -> Result<i64> {
        if resident
            && self
                .cases
                .iter()
                .filter(|c| c.tenancy == tenancy && c.status != "Completed")
                .count()
                >= 25
        {
            return Err(Error::Invalid(
                "This household already has 25 open repairs.",
            ));
        }
        if self.cases.len() >= 1000 {
            return Err(Error::Invalid(
                "This property has reached its repair limit.",
            ));
        }
        let id = new_id();
        let mut repair = Repair {
            id,
            unit,
            tenancy,
            title: required(title, 120)?,
            status: "Reported".into(),
            assignee: String::new(),
            due: String::new(),
            quotes: Vec::new(),
            accepted: None,
            history: Vec::new(),
        };
        repair.log(
            if resident { "Resident" } else { "Management" },
            required(details, 1600)?,
            photo,
            tenancy.is_some(),
        )?;
        self.cases.push(repair);
        Ok(id)
    }

    fn check_size(&self, limit: usize) -> Result<()> {
        if serde_json::to_vec(self).map_err(|_| Error::Internal)?.len() > limit {
            return Err(Error::Invalid(
                "The repair archive is full. Keep photos small.",
            ));
        }
        Ok(())
    }
}

fn current(t: &Tenancy, today: &str) -> bool {
    t.start.as_str() <= today && (t.end.is_empty() || t.end.as_str() >= today)
}

fn active(reg: &Register, id: i64) -> Result<&Tenancy> {
    let today = OffsetDateTime::now_utc().date().to_string();
    reg.tenancies
        .iter()
        .find(|t| t.id == id && current(t, &today))
        .ok_or(Error::Missing)
}

fn units(reg: &Register) -> BTreeSet<&str> {
    reg.units
        .iter()
        .map(|u| u.unit.as_str())
        .chain(reg.plans.iter().map(|u| u.unit.as_str()))
        .collect()
}

pub async fn maintenance(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    let p = db.property(pid).await?;
    if !p.full || !matches!(db.role.as_str(), "owner" | "reviewer") {
        return Err(Error::Forbidden);
    }
    let reg = db.register(pid).await?;
    let today = OffsetDateTime::now_utc().date().to_string();
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let grants = reg
        .maintenance
        .grants
        .iter()
        .filter(|g| g.expires > now)
        .map(|g| (g.tenancy, g))
        .collect::<BTreeMap<_, _>>();
    let households = reg
        .tenancies
        .iter()
        .filter(|t| current(t, &today))
        .map(|t| {
            let mut data = json!({"id":t.id,"name":t.name,"unit":t.unit});
            if db.role == "owner"
                && let Some(g) = grants.get(&t.id)
            {
                data["grant"] = json!({"expires":g.expires,"files":g.files});
            }
            data
        })
        .collect::<Vec<_>>();
    let output = json!({"version":p.version,"repairs":reg.maintenance.cases,"households":households,"units":units(&reg)});
    db.finish(
        "Viewed maintenance",
        Some(pid),
        None,
        Some(p.version),
        false,
    )
    .await?;
    Ok(Json(output))
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Staff {
    Create {
        unit: String,
        tenancy: Option<i64>,
        title: String,
        details: String,
        photo: Option<Photo>,
    },
    Assign {
        id: i64,
        assignee: String,
        due: String,
    },
    Quote {
        id: i64,
        contractor: String,
        amount: String,
    },
    Approve {
        id: i64,
        quote: i64,
    },
    Note {
        id: i64,
        text: String,
        public: bool,
        photo: Option<Photo>,
    },
    Close {
        id: i64,
        resolution: String,
    },
    Reopen {
        id: i64,
        reason: String,
    },
    Invite {
        tenancy: i64,
    },
    Revoke {
        tenancy: i64,
    },
    Share {
        tenancy: i64,
        file: i64,
        enabled: bool,
    },
}

fn issue(
    db: &Session,
    pid: i64,
    issuer: String,
    reg: &mut Register,
    tenancy: i64,
) -> Result<(String, i64)> {
    if !db.app.origin.starts_with("http://127.0.0.1:") {
        return Err(Error::Forbidden);
    }
    let t = active(reg, tenancy)?;
    let now = OffsetDateTime::now_utc();
    let mut expires = now.unix_timestamp() + 7 * 86400;
    if !t.end.is_empty() {
        let end = Date::parse(&t.end, format_description!("[year]-[month]-[day]"))
            .map_err(|_| Error::Internal)?;
        expires = expires.min(end.midnight().assume_utc().unix_timestamp() + 86400);
    }
    let encrypted = db.app.vault.encode(
        INVITE,
        &Invitation {
            tenant: db.tenant,
            issuer,
            pid,
            tenancy,
            expires,
        },
    )?;
    let fingerprint = hex::encode(digest(&SHA256, &encrypted));
    reg.maintenance
        .grants
        .retain(|g| g.tenancy != tenancy && g.expires > now.unix_timestamp());
    reg.maintenance.grants.push(Grant {
        tenancy,
        expires,
        sequence: 0,
        fingerprint,
        files: Vec::new(),
    });
    Ok((hex::encode(encrypted), expires))
}

pub async fn manage_repair(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    Json(input): Json<Staff>,
) -> Reply {
    let issuer = access.user.subject.clone();
    let mut db = Session::begin(app, access).await?;
    if matches!(
        input,
        Staff::Approve { .. } | Staff::Invite { .. } | Staff::Share { .. } | Staff::Revoke { .. }
    ) {
        db.owner()?;
    }
    let p = db.edit(pid).await?;
    let mut reg = db.register(pid).await?;
    let mut result = json!({"version":p.version});
    let (id, action) = match input {
        Staff::Create {
            unit,
            tenancy,
            title,
            details,
            photo,
        } => {
            if !unit.is_empty() && !units(&reg).contains(unit.as_str()) {
                return Err(Error::Invalid("Choose a unit from this property."));
            }
            if let Some(tid) = tenancy
                && active(&reg, tid)?.unit != unit
            {
                return Err(Error::Invalid("The current tenancy must match this unit."));
            }
            let id = reg
                .maintenance
                .create(unit, tenancy, &title, &details, photo, false)?;
            (id, "Opened repair")
        }
        Staff::Assign { id, assignee, due } => {
            let item = reg.maintenance.repair(id)?;
            item.open()?;
            item.assignee = required(&assignee, 120)?;
            item.due = date(&due)?;
            if matches!(item.status.as_str(), "Reported" | "Reopened") {
                item.status = "Assigned".into();
            }
            item.log(
                "Assigned",
                format!("{} · {}", item.assignee, item.due),
                None,
                false,
            )?;
            (id, "Assigned repair")
        }
        Staff::Quote {
            id,
            contractor,
            amount,
        } => {
            let item = reg.maintenance.repair(id)?;
            item.open()?;
            if item.accepted.is_some() || item.quotes.len() >= 20 || domain::cents(&amount)? == 0 {
                return Err(Error::Invalid(
                    "Enter a positive amount on a repair that can accept another quote.",
                ));
            }
            let contractor = required(&contractor, 120)?;
            let amount = domain::amount(&amount)?;
            item.log(
                "Quoted",
                format!("{contractor} · CHF {amount}"),
                None,
                false,
            )?;
            item.quotes.push(Quote {
                id: new_id(),
                contractor,
                amount,
            });
            item.status = "Quoted".into();
            (id, "Recorded repair quote")
        }
        Staff::Approve { id, quote } => {
            let item = reg.maintenance.repair(id)?;
            item.open()?;
            if item.accepted.is_some() {
                return Err(Error::Invalid("A quote has already been approved."));
            }
            let approved = item
                .quotes
                .iter()
                .find(|q| q.id == quote)
                .ok_or(Error::Missing)?;
            item.log(
                "Approved",
                format!("{} · CHF {}", approved.contractor, approved.amount),
                None,
                false,
            )?;
            item.accepted = Some(quote);
            item.status = "Approved".into();
            (id, "Approved repair quote")
        }
        Staff::Note {
            id,
            text,
            public,
            photo,
        } => {
            if public {
                let tenancy = reg
                    .maintenance
                    .repair(id)?
                    .tenancy
                    .ok_or(Error::Invalid("This repair is internal."))?;
                active(&reg, tenancy)?;
            }
            let item = reg.maintenance.repair(id)?;
            item.open()?;
            item.log(
                if public {
                    "Management"
                } else {
                    "Internal note"
                },
                required(&text, 1600)?,
                photo,
                public,
            )?;
            (
                id,
                if public {
                    "Replied to resident"
                } else {
                    "Added repair note"
                },
            )
        }
        Staff::Close { id, resolution } => {
            let item = reg.maintenance.repair(id)?;
            item.open()?;
            if !item.quotes.is_empty() && item.accepted.is_none() {
                return Err(Error::Invalid(
                    "The owner must approve a quote before completion.",
                ));
            }
            item.status = "Completed".into();
            item.log(
                "Completed",
                required(&resolution, 1600)?,
                None,
                item.tenancy.is_some(),
            )?;
            (id, "Completed repair")
        }
        Staff::Reopen { id, reason } => {
            let item = reg.maintenance.repair(id)?;
            if item.status != "Completed" {
                return Err(Error::Invalid("This repair is already open."));
            }
            item.status = "Reopened".into();
            item.log(
                "Reopened",
                required(&reason, 1600)?,
                None,
                item.tenancy.is_some(),
            )?;
            (id, "Reopened repair")
        }
        Staff::Invite { tenancy } => {
            let (code, expires) = issue(&db, pid, issuer, &mut reg, tenancy)?;
            result["code"] = json!(code);
            result["expires"] = json!(expires);
            (tenancy, "Issued resident access")
        }
        Staff::Revoke { tenancy } => {
            reg.maintenance.revoke(tenancy);
            (tenancy, "Revoked resident access")
        }
        Staff::Share {
            tenancy,
            file,
            enabled,
        } => {
            let unit = &active(&reg, tenancy)?.unit;
            if enabled
                && !db.documents(pid).await?.iter().any(|d| {
                    d.evidence.id == file && d.evidence.reviewed && d.evidence.unit == *unit
                })
            {
                return Err(Error::Invalid("Choose a checked file for this unit."));
            }
            let g = reg
                .maintenance
                .grants
                .iter_mut()
                .find(|g| {
                    g.tenancy == tenancy && g.expires > OffsetDateTime::now_utc().unix_timestamp()
                })
                .ok_or(Error::Missing)?;
            g.files.retain(|id| *id != file);
            if enabled {
                g.files.push(file);
            }
            (
                file,
                if enabled {
                    "Shared file with resident"
                } else {
                    "Withdrew resident file"
                },
            )
        }
    };
    reg.maintenance.check_size(MAX_BYTES)?;
    db.save(pid, &reg).await?;
    db.changed(action, &p, Some(id)).await?;
    result["id"] = json!(id);
    Ok(Json(result))
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Portal {
    View {},
    File {
        file: i64,
    },
    Create {
        sequence: i64,
        title: String,
        details: String,
        photo: Option<Photo>,
    },
    Reply {
        sequence: i64,
        id: i64,
        text: String,
        photo: Option<Photo>,
    },
}

fn authenticate(
    app: &App,
    headers: &HeaderMap,
    request_id: Uuid,
) -> Result<(Access, Invitation, String)> {
    if !app.origin.starts_with("http://127.0.0.1:") {
        return Err(Error::Missing);
    }
    if single(headers, "x-housefile") != Some("1")
        || (headers.contains_key("origin")
            && single(headers, "origin") != Some(app.origin.as_str()))
        || (headers.contains_key("sec-fetch-site")
            && single(headers, "sec-fetch-site") != Some("same-origin"))
    {
        return Err(Error::Forbidden);
    }
    if !app.rate.lock().unwrap().allow(None, 1) {
        return Err(Error::Limited);
    }
    let code = single(headers, "authorization")
        .and_then(|s| s.strip_prefix("Resident "))
        .filter(|s| s.len() <= 4096)
        .ok_or(Error::Unauthorized)?;
    let encrypted = hex::decode(code).map_err(|_| Error::Unauthorized)?;
    let fingerprint = hex::encode(digest(&SHA256, &encrypted));
    let claims: Invitation = app
        .vault
        .decode(INVITE, encrypted)
        .map_err(|_| Error::Unauthorized)?;
    let expires = claims.expires;
    if expires <= OffsetDateTime::now_utc().unix_timestamp() {
        return Err(Error::Unauthorized);
    }
    let quota = Principal {
        tenant: claims.tenant,
        subject: format!("resident:{fingerprint}"),
        expires,
    };
    if !app.rate.lock().unwrap().allow(Some(&quota), 4) {
        return Err(Error::Limited);
    }
    let user = Principal {
        tenant: claims.tenant,
        subject: claims.issuer.clone(),
        expires,
    };
    Ok((
        Access {
            user,
            request_id,
            revision: None,
        },
        claims,
        fingerprint,
    ))
}

pub async fn resident(
    State(app): State<App>,
    Extension(request_id): Extension<Uuid>,
    headers: HeaderMap,
    Json(input): Json<Portal>,
) -> Result<Response> {
    let (access, claim, fingerprint) = authenticate(&app, &headers, request_id)?;
    let pid = claim.pid;
    let tid = claim.tenancy;
    // The owner delegates a fixed tenancy. Recheck membership, dates and revocation on every request.
    let mut db = Session::begin(app, access).await?;
    db.owner()?;
    let p = db.property(pid).await?;
    let mut reg = db.register(pid).await?;
    let unit = active(&reg, tid)
        .map_err(|_| Error::Forbidden)?
        .unit
        .clone();
    let g = reg
        .maintenance
        .grants
        .iter()
        .find(|g| g.tenancy == tid && g.fingerprint == fingerprint && g.expires == claim.expires)
        .ok_or(Error::Forbidden)?;
    match input {
        Portal::View {} | Portal::File { .. } => {
            let files = db
                .documents(pid)
                .await?
                .into_iter()
                .filter(|d| {
                    d.evidence.reviewed
                        && d.evidence.unit == unit
                        && g.files.contains(&d.evidence.id)
                })
                .map(|d| json!({"id":d.evidence.id,"name":d.name}))
                .collect::<Vec<_>>();
            if let Portal::File { file } = input {
                if !files.iter().any(|d| d["id"] == file) {
                    return Err(Error::Missing);
                }
                let encrypted = sqlx::query_scalar(
                    "SELECT original FROM hf.documents WHERE tenant=$1 AND property_id=$2 AND id=$3",
                )
                .bind(db.tenant)
                .bind(pid)
                .bind(file)
                .fetch_one(&mut *db.tx)
                .await?;
                let data = db
                    .app
                    .vault
                    .open(db.location(pid, "original", file), encrypted)?;
                let (raw, extension) = super::original_bytes(data)?;
                db.finish(
                    "Resident downloaded file",
                    Some(pid),
                    Some(file),
                    Some(p.version),
                    false,
                )
                .await?;
                return Ok(attachment(
                    raw,
                    format!("housefile-{file}.{extension}"),
                    "application/octet-stream",
                ));
            }
            let cases = reg
                .maintenance
                .cases
                .iter()
                .filter(|c| c.tenancy == Some(tid) && c.unit == unit)
                .map(|c| {
                    let public = c.history.iter().filter(|h| h.public).collect::<Vec<_>>();
                    json!({"id":c.id,"title":c.title,"status":c.status,"history":public})
                })
                .collect::<Vec<_>>();
            let result = json!({"unit":unit,"expires":g.expires,"sequence":g.sequence,"files":files,"repairs":cases});
            db.finish(
                "Resident viewed portal",
                Some(pid),
                Some(tid),
                Some(p.version),
                false,
            )
            .await?;
            Ok(Json(result).into_response())
        }
        Portal::Create { sequence, .. } | Portal::Reply { sequence, .. } => {
            if g.sequence != sequence {
                return Err(Error::Stale);
            }
            db.revision = Some(p.version);
            let property = db.edit(pid).await?;
            let (id, action) = match input {
                Portal::Create {
                    title,
                    details,
                    photo,
                    ..
                } => {
                    let id =
                        reg.maintenance
                            .create(unit, Some(tid), &title, &details, photo, true)?;
                    (id, "Resident reported repair")
                }
                Portal::Reply {
                    id, text, photo, ..
                } => {
                    let item = reg.maintenance.repair(id)?;
                    if item.tenancy != Some(tid) || item.unit != unit {
                        return Err(Error::Missing);
                    }
                    item.open()?;
                    item.log("Resident", required(&text, 1600)?, photo, true)?;
                    (id, "Resident replied to repair")
                }
                _ => unreachable!(),
            };
            reg.maintenance
                .grants
                .iter_mut()
                .find(|g| g.tenancy == tid)
                .ok_or(Error::Forbidden)?
                .sequence += 1;
            // Keep room for staff to resolve open cases after a burst of resident uploads.
            reg.maintenance.check_size(MAX_BYTES - 1024 * 1024)?;
            db.save(pid, &reg).await?;
            db.changed(action, &property, Some(id)).await?;
            Ok(Json(json!({"id":id})).into_response())
        }
    }
}
