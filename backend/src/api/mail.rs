use super::*;
use axum::extract::Multipart;
use std::{
    io::{Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const WORKER: &str = include_str!("mail_worker.py");
const MAX: usize = 1024 * 1024;
const INPUT: Error = Error::Invalid("Choose one .eml message of up to 1 MiB.");
const INVALID: Error =
    Error::Invalid("Could not read this message. Export one unencrypted email as .eml.");
const UNAVAILABLE: Error =
    Error::Invalid("Email preview requires the local development launcher and Python 3.");

fn parse(bytes: &[u8]) -> Result<Value> {
    let python = PathBuf::from(std::env::var_os("HOUSEFILE_MAIL_PYTHON").ok_or(UNAVAILABLE)?);
    if !python.is_absolute() || !python.is_file() {
        return Err(UNAVAILABLE);
    }
    let mut child = Command::new(python)
        .env_clear()
        .args(["-I", "-B", "-S", "-c", WORKER])
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| UNAVAILABLE)?;
    let mut stdin = child.stdin.take().ok_or(Error::Internal)?;
    let stdout = child.stdout.take().ok_or(Error::Internal)?;
    let deadline = Instant::now() + Duration::from_secs(6);
    thread::scope(|s| {
        let send = s.spawn(move || stdin.write_all(bytes));
        let recv = s.spawn(move || {
            let mut data = Vec::new();
            stdout.take((3 * MAX + 1) as u64).read_to_end(&mut data)?;
            Ok::<_, std::io::Error>(data)
        });
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => break,
                Ok(Some(_)) => return Err(INVALID),
                Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(15)),
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(INVALID);
                }
            }
        }
        send.join()
            .map_err(|_| Error::Internal)?
            .map_err(|_| INVALID)?;
        let output = recv
            .join()
            .map_err(|_| Error::Internal)?
            .map_err(|_| INVALID)?;
        if output.len() > 3 * MAX {
            return Err(INVALID);
        }
        serde_json::from_slice(&output).map_err(|_| INVALID)
    })
}

async fn check_access(app: App, access: Access, pid: i64) -> Result<Session> {
    let revision = access.revision;
    let mut db = Session::begin(app, access).await?;
    let p = db.property(pid).await?;
    if !p.full || !matches!(db.role.as_str(), "owner" | "reviewer") {
        return Err(Error::Forbidden);
    }
    if revision != Some(p.version) {
        return Err(Error::Stale);
    }
    Ok(db)
}

pub async fn preview_mail(
    State(app): State<App>,
    Extension(access): Extension<Access>,
    Path(pid): Path<i64>,
    mut form: Multipart,
) -> Reply {
    if !app.origin.starts_with("http://127.0.0.1:") {
        return Err(Error::Forbidden);
    }
    let db = check_access(app.clone(), access.clone(), pid).await?;
    db.tx.rollback().await?;
    let field = form.next_field().await.map_err(|_| INPUT)?.ok_or(INPUT)?;
    if field.name() != Some("file")
        || !field
            .file_name()
            .is_some_and(|f| f.to_ascii_lowercase().ends_with(".eml"))
    {
        return Err(INPUT);
    }
    let bytes = field.bytes().await.map_err(|_| INPUT)?;
    if !(1..=MAX).contains(&bytes.len()) || form.next_field().await.map_err(|_| INPUT)?.is_some() {
        return Err(INPUT);
    }
    let permit = app
        .scans
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error::Limited)?;
    let data = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        parse(&bytes)
    })
    .await
    .map_err(|_| Error::Internal)??;
    let version = access.revision;
    let db = check_access(app, access, pid).await?;
    db.finish("Previewed email", Some(pid), None, version, false)
        .await?;
    Ok(Json(data))
}
