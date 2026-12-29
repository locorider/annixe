use std::collections::BTreeSet;

use crate::{
    Access, App,
    domain::{self, Evidence, Unit},
    error::{Error, Result},
    vault::{Location, Vault},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgPool, Postgres, Transaction};
use time::{OffsetDateTime, macros::format_description};
use uuid::Uuid;

pub async fn ready(pool: &PgPool, vault: &Vault) -> bool {
    sqlx::query_scalar::<_, bool>(
        "SELECT current_user='housefile_api' AND session_user=current_user
        AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)
        AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
        AND NOT has_schema_privilege('hf','CREATE')
        AND NOT has_table_privilege('hf.events','DELETE,TRUNCATE')
        AND NOT has_any_column_privilege('hf.events','INSERT,UPDATE')
        AND EXISTS (SELECT FROM pg_class WHERE oid='hf.events'::regclass AND relrowsecurity AND relforcerowsecurity AND relowner<>r.oid)
        AND EXISTS (SELECT FROM pg_trigger WHERE tgrelid='hf.audit'::regclass AND tgname='emit_event' AND tgenabled='O')
        AND NOT has_table_privilege('hf.audit','UPDATE,DELETE,TRUNCATE')
        AND NOT has_any_column_privilege('hf.audit','UPDATE')
        AND NOT has_table_privilege('hf.access_history','DELETE,TRUNCATE')
        AND NOT has_any_column_privilege('hf.access_history','SELECT,INSERT,UPDATE')
        AND NOT EXISTS (SELECT FROM unnest(ARRAY['actor','tenant','at','request_id','event']) c
                        WHERE has_column_privilege('hf.audit', c, 'INSERT'))
        AND NOT EXISTS (SELECT FROM unnest(ARRAY['hf.members','hf.property_access','hf.document_access',
            'hf.installation']) t WHERE has_table_privilege(t,'DELETE,TRUNCATE')
            OR has_any_column_privilege(t,'INSERT,UPDATE'))
        AND (SELECT count(*)=7 FROM pg_class WHERE relnamespace='hf'::regnamespace
            AND relname IN ('members','property_access','document_access','properties','registers','documents','audit')
            AND relrowsecurity AND relforcerowsecurity AND relowner<>r.oid)
        AND EXISTS(SELECT FROM hf.installation WHERE schema_version=1 AND key_hash=$1)
        FROM pg_roles r WHERE rolname=current_user"
    )
    .bind(&vault.key_hash)
    .fetch_one(pool)
    .await
    .unwrap_or(false)
}

pub fn new_id() -> i64 {
    // JavaScript must round-trip each opaque ID without losing precision.
    (Uuid::new_v4().as_u128() & ((1 << 52) - 1)) as i64 + 1
}

pub fn timestamp(time: OffsetDateTime) -> String {
    time.format(format_description!(
        "[year]-[month]-[day] [hour]:[minute]:[second]"
    ))
    .expect("UTC timestamp")
}

#[derive(Serialize, Deserialize)]
pub struct Header {
    pub name: String,
    pub city: String,
    pub owner: String,
    pub manager: String,
}

#[derive(Serialize, Deserialize)]
pub struct Document {
    #[serde(flatten)]
    pub evidence: Evidence,
    pub name: String,
    pub digest: String,
    pub reason: String,
    pub date: String,
    pub created: String,
}

#[derive(Serialize, Deserialize)]
pub struct Task {
    pub id: i64,
    pub title: String,
    pub due: String,
    pub assignee: String,
    pub unit: String,
    pub done: bool,
    pub note: String,
}

#[derive(Serialize, Deserialize)]
pub struct Baseline {
    pub at: String,
    pub version: i64,
    pub units: Value,
}

#[derive(Serialize, Deserialize, Default)]
pub struct Register {
    pub units: Vec<Unit>,
    pub tasks: Vec<Task>,
    pub baseline: Option<Baseline>,
    #[serde(default)]
    pub tenancies: Vec<crate::api::Tenancy>,
    #[serde(default)]
    pub plans: Vec<crate::api::PlanUnit>,
    #[serde(default)]
    pub finance: crate::api::Finance,
    #[serde(default)]
    pub accounting: crate::api::Accounting,
    #[serde(default)]
    pub forecasts: crate::api::Forecasts,
    #[serde(default)]
    pub maintenance: crate::api::Maintenance,
    #[serde(default)]
    pub workflows: crate::api::Workflows,
    #[serde(default)]
    pub services: crate::api::Services,
}

impl Register {
    pub fn unit(&self, input: &str, required: bool) -> Result<String> {
        let unit = input.trim().to_uppercase();
        if (!required && unit.is_empty()) || self.units.iter().any(|u| u.unit == unit) {
            Ok(unit)
        } else {
            Err(Error::Invalid("Select a unit on the current rent roll."))
        }
    }
}

pub struct Session {
    pub tx: Transaction<'static, Postgres>,
    pub app: App,
    pub tenant: Uuid,
    pub role: String,
    expires: i64,
    pub(crate) revision: Option<i64>,
}

pub struct Property {
    pub id: i64,
    pub version: i64,
    header: Header,
    pub(crate) full: bool,
}

impl Session {
    pub async fn begin(app: App, access: Access) -> Result<Self> {
        let Access {
            user,
            request_id,
            revision,
        } = access;
        let mut tx = app.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "SELECT set_config('hf.tenant',$1,true),
                    set_config('hf.actor',$2,true),
                    set_config('hf.request',$3,true)",
        )
        .bind(user.tenant.to_string())
        .bind(&user.subject)
        .bind(request_id.to_string())
        .execute(&mut *tx)
        .await?;
        let role = sqlx::query_scalar::<_, Option<String>>("SELECT hf.role()")
            .fetch_one(&mut *tx)
            .await?
            .ok_or(Error::Forbidden)?;
        if OffsetDateTime::now_utc().unix_timestamp() >= user.expires {
            return Err(Error::Unauthorized);
        }
        Ok(Self {
            tx,
            app,
            tenant: user.tenant,
            role,
            expires: user.expires,
            revision,
        })
    }

    pub fn owner(&self) -> Result<()> {
        if self.role != "owner" {
            return Err(Error::Forbidden);
        }
        Ok(())
    }

    pub fn location(&self, pid: i64, kind: &'static str, id: i64) -> Location {
        Location(self.tenant, pid, kind, id)
    }

    pub async fn property(&mut self, pid: i64) -> Result<Property> {
        let (data, version, full): (Vec<u8>, i64, bool) = sqlx::query_as(
            "SELECT header,version,hf.full_access(id) FROM hf.properties WHERE tenant=$1 AND id=$2",
        )
        .bind(self.tenant)
        .bind(pid)
        .fetch_one(&mut *self.tx)
        .await?;
        let header = self
            .app
            .vault
            .decode(self.location(pid, "header", pid), data)?;
        Ok(Property {
            id: pid,
            header,
            version,
            full,
        })
    }

    pub async fn edit(&mut self, pid: i64) -> Result<Property> {
        let mut property = self.property(pid).await?;
        if !property.full || !matches!(self.role.as_str(), "owner" | "reviewer") {
            return Err(Error::Forbidden);
        }
        if self.revision != Some(property.version) {
            return Err(Error::Stale);
        }
        // Acquire the property write lock before changing any evidence or register rows.
        property.version = sqlx::query_scalar(
            "UPDATE hf.properties SET version=version+1
             WHERE tenant=$1 AND id=$2 AND version=$3 RETURNING version",
        )
        .bind(self.tenant)
        .bind(pid)
        .bind(property.version)
        .fetch_one(&mut *self.tx)
        .await?;
        Ok(property)
    }

    pub async fn register(&mut self, pid: i64) -> Result<Register> {
        let data =
            sqlx::query_scalar("SELECT data FROM hf.registers WHERE tenant=$1 AND property_id=$2")
                .bind(self.tenant)
                .bind(pid)
                .fetch_one(&mut *self.tx)
                .await?;
        self.app
            .vault
            .decode(self.location(pid, "register", pid), data)
    }

    pub async fn save(&mut self, pid: i64, register: &Register) -> Result<()> {
        let data = self
            .app
            .vault
            .encode(self.location(pid, "register", pid), register)?;
        sqlx::query(
            "UPDATE hf.registers SET data=$3
                 WHERE tenant=$1 AND property_id=$2 RETURNING property_id",
        )
        .bind(self.tenant)
        .bind(pid)
        .bind(data)
        .fetch_one(&mut *self.tx)
        .await?;
        Ok(())
    }

    pub async fn documents(&mut self, pid: i64) -> Result<Vec<Document>> {
        let docs = sqlx::query_as::<_, (i64, Vec<u8>)>(
            "SELECT id,metadata FROM hf.documents
             WHERE tenant=$1 AND property_id=$2 ORDER BY created DESC,id DESC",
        )
        .bind(self.tenant)
        .bind(pid)
        .fetch_all(&mut *self.tx)
        .await?;
        docs.into_iter()
            .map(|(did, data)| {
                self.app
                    .vault
                    .decode(self.location(pid, "metadata", did), data)
            })
            .collect()
    }

    pub async fn grid(&mut self, pid: i64, units: &[Unit]) -> Result<Vec<Value>> {
        let evidence = self
            .documents(pid)
            .await?
            .into_iter()
            .map(|d| d.evidence)
            .collect::<Vec<_>>();
        Ok(domain::reconcile(units, &evidence).0)
    }

    pub async fn snapshot(&mut self, p: Property) -> Result<Value> {
        let pid = p.id;
        let mut info = json!({
            "id":pid, "name":p.header.name, "city":p.header.city, "owner":p.header.owner,
            "manager":p.header.manager, "sample":false, "version":0, "access":"documents",
            "rows":[], "unmatched":[], "tasks":[], "events":[], "baseline":null, "changes":[]
        });
        let documents = self.documents(pid).await?;
        info["docs"] = json!(documents);
        if !p.full {
            info["owner"] = json!("");
            info["manager"] = json!("");
            return Ok(info);
        }
        info["version"] = json!(p.version);
        info["access"] = json!(self.role);
        let mut reg = self.register(pid).await?;
        let evidence: Vec<_> = documents.into_iter().map(|d| d.evidence).collect();
        let (rows, unmatched) = domain::reconcile(&reg.units, &evidence);
        if let Some(prior) = reg.baseline {
            info["baseline"] = json!({"version":prior.version,"at":prior.at});
            let now = domain::baseline_rows(&rows);
            let keys = prior
                .units
                .as_object()
                .ok_or(Error::Internal)?
                .keys()
                .chain(now.as_object().ok_or(Error::Internal)?.keys())
                .collect::<BTreeSet<_>>();
            info["changes"] = Value::Array(
                keys.into_iter()
                    .filter(|unit| prior.units[*unit] != now[*unit])
                    .map(|unit| json!({"unit":unit,"before":prior.units[unit],"after":now[unit]}))
                    .collect(),
            );
        }
        reg.tasks
            .sort_by(|a, b| (a.done, &a.due, a.id).cmp(&(b.done, &b.due, b.id)));
        info["tasks"] = json!(reg.tasks);
        info["rows"] = Value::Array(rows);
        info["unmatched"] = json!(unmatched);
        let history = sqlx::query_as::<_, (OffsetDateTime, String, Option<i64>, i64)>(
            "SELECT at,action,object_id,version FROM hf.audit
             WHERE property_id=$1 AND changed ORDER BY event DESC LIMIT 201",
        )
        .bind(pid)
        .fetch_all(&mut *self.tx)
        .await?;
        info["history_truncated"] = json!(history.len() > 200);
        let events = history
            .into_iter()
            .take(200)
            .map(|(at, action, object, version)| {
                let label = object.map(|id| format!(" #{id}")).unwrap_or_default();
                let detail = format!("{action}{label} · Revision {version}");
                json!({"at": timestamp(at), "detail": detail})
            });
        info["events"] = Value::Array(events.collect());
        Ok(info)
    }

    pub async fn finish(
        mut self,
        action: &'static str,
        pid: Option<i64>,
        object: Option<i64>,
        version: Option<i64>,
        changed: bool,
    ) -> Result<()> {
        if OffsetDateTime::now_utc().unix_timestamp() >= self.expires {
            return Err(Error::Unauthorized);
        }
        sqlx::query(
            "INSERT INTO hf.audit(action,property_id,object_id,version,changed)
             VALUES ($1,$2,$3,$4,$5)",
        )
        .bind(action)
        .bind(pid)
        .bind(object)
        .bind(version)
        .bind(changed)
        .execute(&mut *self.tx)
        .await?;
        self.tx.commit().await?;
        Ok(())
    }

    pub async fn changed(
        self,
        action: &'static str,
        p: &Property,
        object: Option<i64>,
    ) -> Result<()> {
        self.finish(action, Some(p.id), object, Some(p.version), true)
            .await
    }
}
