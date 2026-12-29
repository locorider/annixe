mod pdf;
pub use pdf::{original_bytes, pdf_capabilities};

use super::*;
use crate::{
    domain::Evidence,
    intake,
    store::{Document, timestamp},
};
use aws_lc_rs::digest::{SHA256, digest};
use axum::extract::{Multipart, Query};

const MAX_PROPERTY_BYTES: i64 = 16 * 1024 * 1024;
const BAD_UPLOAD: Error = Error::Invalid("Select one supported document of up to 1 MiB.");

pub async fn upload(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    mut form: Multipart,
) -> Reply {
    let field = form
        .next_field()
        .await
        .map_err(|_| BAD_UPLOAD)?
        .ok_or(BAD_UPLOAD)?;
    if field.name() != Some("file") {
        return Err(BAD_UPLOAD);
    }
    let name = field.file_name().ok_or(BAD_UPLOAD)?.to_owned();
    let bytes = field.bytes().await.map_err(|_| BAD_UPLOAD)?.to_vec();
    if form.next_field().await.map_err(|_| BAD_UPLOAD)?.is_some() {
        return Err(BAD_UPLOAD);
    }
    // Keep the property lock and database connection free during native parsing.
    // Recheck the grant and revision when committing the result.
    let mut preflight = Session::begin(app.clone(), access.clone()).await?;
    let property = preflight.property(pid).await?;
    if !property.full || !matches!(preflight.role.as_str(), "owner" | "reviewer") {
        return Err(Error::Forbidden);
    }
    if access.revision != Some(property.version) {
        return Err(Error::Stale);
    }
    preflight.tx.rollback().await?;
    let permit = app
        .scans
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error::Limited)?;
    let (name, hash, prepared) = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let hash = hex::encode(digest(&SHA256, &bytes));
        let result = pdf::prepare(&name, bytes);
        (name, hash, result)
    })
    .await
    .map_err(|_| Error::Internal)?;
    let (bytes, s) = prepared?;
    let mut db = Session::begin(app, access).await?;
    let p = db.edit(pid).await?;
    let (size, count): (i64, i64) = sqlx::query_as(
        "SELECT coalesce(sum(octet_length(original)),0),count(*)
         FROM hf.documents WHERE tenant=$1 AND property_id=$2",
    )
    .bind(db.tenant)
    .bind(pid)
    .fetch_one(&mut *db.tx)
    .await?;
    if size + bytes.len() as i64 + 28 > MAX_PROPERTY_BYTES || count >= 2000 {
        return Err(Error::Invalid(
            "This property has reached the local search limit of 16 MiB or 2,000 documents.",
        ));
    }
    if db.documents(pid).await?.iter().any(|d| d.digest == hash) {
        return Err(Error::Invalid(
            "This property already has an identical file.",
        ));
    }
    let id = new_id();
    let doc = Document {
        name,
        digest: hash,
        created: timestamp(OffsetDateTime::now_utc()),
        date: s.date,
        reason: s.reason,
        evidence: Evidence {
            id,
            unit: s.unit,
            category: s.category,
            rent: s.rent,
            reviewed: false,
        },
    };
    let metadata = db
        .app
        .vault
        .encode(db.location(pid, "metadata", id), &doc)?;
    let original = db.app.vault.seal(db.location(pid, "original", id), bytes)?;
    sqlx::query(
        "INSERT INTO hf.documents(tenant,property_id,id,metadata,original) VALUES ($1,$2,$3,$4,$5)",
    )
    .bind(db.tenant)
    .bind(pid)
    .bind(id)
    .bind(metadata)
    .bind(original)
    .execute(&mut *db.tx)
    .await?;
    db.changed("Imported document", &p, Some(id)).await?;
    Ok(Json(json!({"id":id})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Options {
    download: Option<u8>,
}

pub async fn document(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path((pid, id)): Path<(i64, i64)>,
    Query(options): Query<Options>,
) -> Result<Response> {
    let mut db = Session::begin(app, access).await?;
    let p = db.property(pid).await?;
    let encrypted = sqlx::query_scalar(
        "SELECT original FROM hf.documents WHERE tenant=$1 AND property_id=$2 AND id=$3",
    )
    .bind(db.tenant)
    .bind(pid)
    .bind(id)
    .fetch_one(&mut *db.tx)
    .await?;
    let data = db
        .app
        .vault
        .open(db.location(pid, "original", id), encrypted)?;
    let (action, response) = if options.download == Some(1) {
        let (raw, extension) = original_bytes(data)?;
        (
            "Downloaded original",
            attachment(
                raw,
                format!("housefile-{id}.{extension}"),
                "application/octet-stream",
            ),
        )
    } else {
        let content = pdf::unpack(&data)?;
        let mut body = json!({"pages":intake::pages(content.text)});
        if !content.ocr_pages.is_empty() {
            body["ocr_pages"] = json!(content.ocr_pages);
        }
        ("Read document", Json(body).into_response())
    };
    db.finish(action, Some(pid), Some(id), Some(p.version), false)
        .await?;
    Ok(response)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, untagged)]
pub enum Review {
    Remove {
        remove: bool,
    },
    Confirm {
        category: String,
        #[serde(default)]
        unit: String,
        #[serde(default)]
        rent: String,
        #[serde(default)]
        date: String,
    },
}

pub async fn review(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path((pid, id)): Path<(i64, i64)>,
    Json(input): Json<Review>,
) -> Reply {
    let mut db = Session::begin(app, access).await?;
    let p = db.edit(pid).await?;
    let mut reg = db.register(pid).await?;
    let action = match input {
        Review::Remove { remove: true } => {
            db.owner()?;
            sqlx::query(
                "DELETE FROM hf.documents
                     WHERE tenant=$1 AND property_id=$2 AND id=$3 RETURNING id",
            )
            .bind(db.tenant)
            .bind(pid)
            .bind(id)
            .fetch_one(&mut *db.tx)
            .await?;
            "Removed document"
        }
        Review::Remove { remove: false } => {
            return Err(Error::Invalid("Confirm removal or supply review fields."));
        }
        Review::Confirm {
            category,
            unit,
            rent,
            date: deadline,
        } => {
            let data = sqlx::query_scalar(
                "SELECT metadata FROM hf.documents WHERE tenant=$1 AND property_id=$2 AND id=$3",
            )
            .bind(db.tenant)
            .bind(pid)
            .bind(id)
            .fetch_one(&mut *db.tx)
            .await?;
            let path = db.location(pid, "metadata", id);
            let mut doc: Document = db.app.vault.decode(path, data)?;
            let index = domain::CATEGORIES
                .iter()
                .position(|label| *label == category)
                .ok_or(Error::Invalid("Select a category."))?;
            let unit = reg.unit(&unit, index < 3)?;
            let rent = if index < 2 && !rent.is_empty() {
                domain::amount(&rent)?
            } else {
                String::new()
            };
            doc.evidence = Evidence {
                id,
                unit,
                category,
                rent,
                reviewed: true,
            };
            doc.date = if deadline.is_empty() {
                deadline
            } else {
                date(&deadline)?
            };
            doc.reason.clear();
            sqlx::query(
                "UPDATE hf.documents SET metadata=$4
                     WHERE tenant=$1 AND property_id=$2 AND id=$3 RETURNING id",
            )
            .bind(db.tenant)
            .bind(pid)
            .bind(id)
            .bind(db.app.vault.encode(path, &doc)?)
            .fetch_one(&mut *db.tx)
            .await?;
            "Reviewed document"
        }
    };
    if reg.maintenance.withdraw(id) {
        db.save(pid, &reg).await?;
    }
    db.changed(action, &p, Some(id)).await?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Question {
    query: String,
}

pub async fn search(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    Json(input): Json<Question>,
) -> Reply {
    let query = required(&input.query, 500)?;
    let mut db = Session::begin(app, access).await?;
    let p = db.property(pid).await?;
    let hits = ranked(&mut db, pid, query).await?;
    db.finish(
        "Searched documents",
        Some(pid),
        None,
        Some(p.version),
        false,
    )
    .await?;
    Ok(Json(json!({"hits":hits,"answer":""})))
}

async fn ranked(db: &mut Session, pid: i64, query: String) -> Result<Vec<Value>> {
    let app = db.app.clone();
    let permit = app
        .scans
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error::Limited)?;
    // RLS selects permitted ciphertext before decryption or ranking.
    let records = sqlx::query_as::<_, (i64, Vec<u8>, Vec<u8>)>(
        "SELECT id,metadata,original FROM hf.documents
         WHERE tenant=$1 AND property_id=$2 ORDER BY created DESC,id DESC",
    )
    .bind(db.tenant)
    .bind(pid)
    .fetch_all(&mut *db.tx)
    .await?;
    let tenant = db.tenant;
    tokio::task::spawn_blocking(move || -> Result<Vec<Value>> {
        use crate::vault::Location;
        let _permit = permit;
        let mut search = intake::Search::new(&query);
        for (id, metadata, original) in records {
            let doc: Document = app
                .vault
                .decode(Location(tenant, pid, "metadata", id), metadata)?;
            let data = app
                .vault
                .open(Location(tenant, pid, "original", id), original)?;
            let text = pdf::unpack(&data)?.text;
            search.add(
                id,
                &doc.name,
                &doc.evidence.unit,
                &doc.evidence.category,
                text,
            );
        }
        Ok(search.hits())
    })
    .await
    .map_err(|_| Error::Internal)?
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    query: String,
    model: String,
    sources: Vec<(i64, usize, String)>,
}

impl Draft {
    fn matches(&self, hits: &[Value]) -> bool {
        !hits.is_empty()
            && hits.len() == self.sources.len()
            && hits
                .iter()
                .zip(&self.sources)
                .all(|(hit, (id, page, text))| {
                    hit["doc_id"] == *id && hit["page"] == *page && hit["text"] == text.as_str()
                })
    }
}

pub async fn draft(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    Json(input): Json<Draft>,
) -> Reply {
    const REFRESH: Error = Error::Invalid("Run the search again and check the sources.");
    static GENERATION: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let query = required(&input.query, 500)?;
    let mut db = Session::begin(app.clone(), access.clone()).await?;
    let version = db.property(pid).await?.version;
    let role = db.role.clone();
    if ollama::model().as_ref() != Some(&input.model) {
        db.finish(
            "Rejected local draft",
            Some(pid),
            None,
            Some(version),
            false,
        )
        .await?;
        return Err(Error::Invalid("This local model is unavailable."));
    }
    let _permit = GENERATION.try_acquire().map_err(|_| Error::Limited)?;
    let hits = ranked(&mut db, pid, query.clone()).await?;
    if !input.matches(&hits) {
        db.finish(
            "Rejected local draft",
            Some(pid),
            None,
            Some(version),
            false,
        )
        .await?;
        return Err(REFRESH);
    }
    let excerpts = hits
        .iter()
        .map(|h| h["text"].as_str().ok_or(Error::Internal))
        .collect::<Result<Vec<_>>>()?;
    // Commit the attempt before sending excerpts, even if the model times out.
    db.finish(
        "Requested local draft",
        Some(pid),
        None,
        Some(version),
        false,
    )
    .await?;
    let answer = ollama::generate(&input.model, &query, &excerpts).await?;

    // Revoking access to a document leaves the property version unchanged.
    let mut db = Session::begin(app, access).await?;
    if db.property(pid).await?.version != version
        || db.role != role
        || !input.matches(&ranked(&mut db, pid, query).await?)
    {
        return Err(REFRESH);
    }
    db.finish(
        "Returned local draft",
        Some(pid),
        None,
        Some(version),
        false,
    )
    .await?;
    Ok(Json(json!({"answer":answer})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn approved_excerpts_must_still_match_in_citation_order() {
        let mut search = intake::Search::new("lease");
        search.add(
            1,
            "first.txt",
            "",
            "",
            "Lease begins in June.\x0cLease ends in May.",
        );
        let mut hits = search.hits();
        let request = Draft {
            model: "local".to_owned(),
            query: "lease".to_owned(),
            sources: vec![
                (1, 1, "Lease begins in June.".to_owned()),
                (1, 2, "Lease ends in May.".to_owned()),
            ],
        };
        assert!(request.matches(&hits));
        assert!(!request.matches(&hits[..1]));
        hits.reverse();
        assert!(!request.matches(&hits));
        hits.reverse();
        hits[0]["doc_id"] = json!(2);
        assert!(!request.matches(&hits));
    }
}
