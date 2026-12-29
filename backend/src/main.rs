mod api;
mod domain;
mod error;
mod identity;
mod intake;
mod store;
mod vault;

use crate::{
    error::{Error, Result},
    identity::{Principal, Verifier},
    vault::Vault,
};
use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, MatchedPath, Request, State},
    http::{HeaderMap, StatusCode, Uri, header},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
};
use serde_json::json;
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions, PgSslMode},
};
use std::{
    collections::HashMap,
    env, fs,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{net::TcpListener, sync::Semaphore};
use uuid::Uuid;
use zeroize::Zeroizing;

type App = Arc<Service>;

struct Service {
    pool: PgPool,
    vault: Vault,
    verifier: Verifier,
    origin: String,
    host: String,
    rate: Mutex<Window>,
    slots: Semaphore,
    scans: Arc<Semaphore>,
}

struct Window {
    start: Instant,
    total: usize,
    usage: HashMap<(Uuid, String), usize>,
}
impl Window {
    fn new() -> Self {
        Self {
            start: Instant::now(),
            total: 0,
            usage: HashMap::new(),
        }
    }
    fn allow(&mut self, caller: Option<&Principal>, cost: usize) -> bool {
        if self.start.elapsed() >= Duration::from_secs(60) {
            *self = Self::new();
        }
        if let Some(user) = caller {
            let count = self
                .usage
                .entry((user.tenant, user.subject.clone()))
                .or_default();
            *count += cost;
            *count <= 240
        } else {
            self.total += 1;
            self.total <= 2400
        }
    }
}

#[derive(Clone)]
struct Access {
    user: Principal,
    request_id: Uuid,
    revision: Option<i64>,
}

fn single<'a>(headers: &'a HeaderMap, key: &str) -> Option<&'a str> {
    let mut values = headers.get_all(key).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

async fn authorize(State(app): State<App>, mut req: Request, next: Next) -> Result<Response> {
    let h = req.headers();
    if single(h, "x-housefile") != Some("1")
        || (h.contains_key("origin") && single(h, "origin") != Some(app.origin.as_str()))
        || (h.contains_key("sec-fetch-site") && single(h, "sec-fetch-site") != Some("same-origin"))
    {
        return Err(Error::Forbidden);
    }
    if !app.rate.lock().unwrap().allow(None, 1) {
        return Err(Error::Limited);
    }
    let user = single(h, "authorization")
        .and_then(|value| value.strip_prefix("Bearer "))
        .and_then(|token| app.verifier.verify(token))
        .ok_or(Error::Unauthorized)?;
    let cost = if req.uri().path().ends_with("/search")
        || req.uri().path().ends_with("/draft")
        || req.uri().path().ends_with("/portfolio")
    {
        12
    } else {
        1
    };
    if !app.rate.lock().unwrap().allow(Some(&user), cost) {
        return Err(Error::Limited);
    }
    let revision = single(h, "if-match").and_then(|s| s.parse().ok());
    let request_id = *req.extensions().get::<Uuid>().ok_or(Error::Internal)?;
    req.extensions_mut().insert(Access {
        user,
        request_id,
        revision,
    });
    Ok(next.run(req).await)
}

async fn perimeter(State(app): State<App>, mut req: Request, next: Next) -> Response {
    let id = Uuid::new_v4();
    req.extensions_mut().insert(id);
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map(|p| p.as_str().to_owned())
        .unwrap_or_default();
    let start = Instant::now();
    let is_api = req.uri().path().starts_with("/api/");
    let mut response = if single(req.headers(), "host") != Some(app.host.as_str()) {
        Error::Forbidden.into_response()
    } else if app.origin.starts_with("https://")
        && !is_api
        && !matches!(route.as_str(), "/livez" | "/readyz")
    {
        Error::Missing.into_response()
    } else if let Ok(_slot) = app.slots.try_acquire() {
        tokio::time::timeout(Duration::from_secs(25), next.run(req))
            .await
            .unwrap_or_else(|_| Error::Unavailable.into_response())
    } else {
        Error::Limited.into_response()
    };
    let status = response.status();
    if status.is_client_error()
        && single(response.headers(), "content-type") != Some("application/json")
    {
        response = (
            status,
            Json(json!({"error":"Check the path, request size and fields."})),
        )
            .into_response();
    }
    let headers = response.headers_mut();
    if app.origin.starts_with("https://") {
        headers.insert(
            "strict-transport-security",
            "max-age=31536000".parse().unwrap(),
        );
    }
    headers.insert("x-request-id", id.to_string().parse().unwrap());
    for (key, value) in [
        ("cache-control", "no-store"),
        ("x-content-type-options", "nosniff"),
        ("referrer-policy", "no-referrer"),
        ("cross-origin-resource-policy", "same-origin"),
        (
            "content-security-policy",
            "default-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'",
        ),
    ] {
        headers.insert(key, value.parse().unwrap());
    }
    tracing::info!(request_id=%id,route,status=status.as_u16(),duration_ms=start.elapsed().as_millis() as u64,"http");
    response
}

async fn ready(State(app): State<App>) -> StatusCode {
    if store::ready(&app.pool, &app.vault).await {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    }
}

fn router(app: App) -> Router {
    let api = Router::new()
        .route("/state", get(api::state))
        .route(
            "/portfolio",
            post(api::compare).layer(DefaultBodyLimit::max(2048)),
        )
        .route("/properties", post(api::create))
        .route("/{pid}/roll", post(api::roll))
        .route("/{pid}/upload", post(api::upload))
        .route("/{pid}/doc/{did}", get(api::document).post(api::review))
        .route("/{pid}/tasks", post(api::task))
        .route(
            "/{pid}/services",
            get(api::services).post(api::save_service),
        )
        .route("/{pid}/audit", get(api::audit))
        .route("/{pid}/mail", post(api::preview_mail))
        .route("/{pid}/workflows", get(api::workflows).post(api::workflow))
        .route("/{pid}/plan", get(api::plan).post(api::save_plan))
        .route(
            "/{pid}/maintenance",
            get(api::maintenance).post(api::manage_repair),
        )
        .route(
            "/{pid}/forecast",
            get(api::forecast).post(api::save_forecast),
        )
        .route(
            "/{pid}/accounting",
            get(api::accounting)
                .post(api::save_accounting)
                .layer(DefaultBodyLimit::max(2_100_000)),
        )
        .route("/{pid}/finance", get(api::finance).post(api::save_finance))
        .route(
            "/{pid}/tenancies",
            get(api::tenancies).post(api::save_tenancy),
        )
        .route("/{pid}/baseline", post(api::baseline))
        .route("/{pid}/search", post(api::search))
        .route(
            "/{pid}/draft",
            post(api::draft).layer(DefaultBodyLimit::max(64 * 1024)),
        )
        .route("/{pid}/export/{kind}", get(api::export))
        .route_layer(middleware::from_fn_with_state(app.clone(), authorize));
    Router::new()
        .nest("/api", api)
        .route("/api/resident", post(api::resident))
        .route("/livez", get(|| async { StatusCode::OK }))
        .route("/readyz", get(ready))
        .route(
            "/",
            get(|| async {
                Html(include_str!("../../static/index.html").replacen(
                    "<html ",
                    r#"<html data-backend="rust" "#,
                    1,
                ))
            }),
        )
        .route(
            "/static/site.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    Body::from(include_str!("../../static/site.js")),
                )
            }),
        )
        .route(
            "/static/site.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css")],
                    Body::from(include_str!("../../static/site.css")),
                )
            }),
        )
        .route(
            "/static/workspace.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    Body::from(include_str!("../../static/workspace.js")),
                )
            }),
        )
        .route(
            "/static/workspace.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css")],
                    Body::from(include_str!("../../static/workspace.css")),
                )
            }),
        )
        .route(
            "/static/building.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    Body::from(include_str!("../../static/building.js")),
                )
            }),
        )
        .route(
            "/static/building.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css")],
                    Body::from(include_str!("../../static/building.css")),
                )
            }),
        )
        .route(
            "/static/maintenance.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    Body::from(include_str!("../../static/maintenance.js")),
                )
            }),
        )
        .route(
            "/static/maintenance.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css")],
                    Body::from(include_str!("../../static/maintenance.css")),
                )
            }),
        )
        .route(
            "/static/services.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    Body::from(include_str!("../../static/services.js")),
                )
            }),
        )
        .route(
            "/static/services.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css")],
                    Body::from(include_str!("../../static/services.css")),
                )
            }),
        )
        .route(
            "/static/mail.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    Body::from(include_str!("../../static/mail.js")),
                )
            }),
        )
        .route(
            "/static/mail.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css")],
                    Body::from(include_str!("../../static/mail.css")),
                )
            }),
        )
        .route(
            "/static/workflows.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    Body::from(include_str!("../../static/workflows.js")),
                )
            }),
        )
        .route(
            "/static/workflows.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css")],
                    Body::from(include_str!("../../static/workflows.css")),
                )
            }),
        )
        .route(
            "/static/audit.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    Body::from(include_str!("../../static/audit.js")),
                )
            }),
        )
        .route(
            "/static/audit.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css")],
                    Body::from(include_str!("../../static/audit.css")),
                )
            }),
        )
        .route(
            "/static/forecast.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    Body::from(include_str!("../../static/forecast.js")),
                )
            }),
        )
        .route(
            "/static/forecast.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css")],
                    Body::from(include_str!("../../static/forecast.css")),
                )
            }),
        )
        .route(
            "/static/accounting.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    Body::from(include_str!("../../static/accounting.js")),
                )
            }),
        )
        .route(
            "/static/accounting.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css")],
                    Body::from(include_str!("../../static/accounting.css")),
                )
            }),
        )
        .route(
            "/static/finance.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    Body::from(include_str!("../../static/finance.js")),
                )
            }),
        )
        .route(
            "/static/finance.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css")],
                    Body::from(include_str!("../../static/finance.css")),
                )
            }),
        )
        .route(
            "/static/intelligence.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    Body::from(include_str!("../../static/intelligence.js")),
                )
            }),
        )
        .route(
            "/static/intelligence.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css")],
                    Body::from(include_str!("../../static/intelligence.css")),
                )
            }),
        )
        .route(
            "/static/mark.svg",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/svg+xml")],
                    Body::from(include_str!("../../static/mark.svg")),
                )
            }),
        )
        .layer(DefaultBodyLimit::max(1_250_000))
        .layer(middleware::from_fn_with_state(app.clone(), perimeter))
        .with_state(app)
}

fn setting(name: &'static str) -> std::result::Result<String, &'static str> {
    env::var(name).ok().filter(|s| !s.is_empty()).ok_or(name)
}

async fn shutdown() {
    use tokio::signal::{
        ctrl_c,
        unix::{SignalKind, signal},
    };
    let mut terminate = signal(SignalKind::terminate()).expect("SIGTERM handler");
    tokio::select! { _=ctrl_c()=>{}, _=terminate.recv()=>{} }
}

#[tokio::main]
async fn main() -> std::result::Result<(), &'static str> {
    use tracing_subscriber::{filter::Targets, prelude::*};
    tracing_subscriber::registry()
        .with(tracing_subscriber::fmt::layer().json().with_target(false))
        .with(Targets::new().with_target("housefile", tracing::Level::INFO))
        .init();
    let origin = setting("HOUSEFILE_ORIGIN")?;
    let port = env::var("HOUSEFILE_PORT")
        .unwrap_or_else(|_| "8742".into())
        .parse::<u16>()
        .map_err(|_| "Invalid port")?;
    let url = origin.parse::<Uri>().map_err(|_| "Invalid origin")?;
    let host = url.authority().ok_or("Missing origin host")?.to_string();
    if host.contains('@')
        || (origin != format!("http://127.0.0.1:{port}") && origin != format!("https://{host}"))
    {
        return Err("Set an exact HTTPS origin or the local development origin");
    }
    let public =
        fs::read(setting("HOUSEFILE_PUBLIC_KEY_FILE")?).map_err(|_| "Cannot read identity key")?;
    let issuer = setting("HOUSEFILE_ISSUER")?;
    let dev = origin.starts_with("http://");
    if dev != (issuer == "https://id.housefile.test") {
        return Err(
            "The development issuer requires the local origin. Use HTTPS for customer identity.",
        );
    }
    let verifier = Verifier::new(&issuer, &setting("HOUSEFILE_AUDIENCE")?, &public)?;
    let key = Zeroizing::new(
        fs::read(setting("HOUSEFILE_DATA_KEY_FILE")?).map_err(|_| "Cannot read data key")?,
    );
    let vault = Vault::new(&key).map_err(|_| "Invalid data key")?;
    drop(key);
    let database_url = Zeroizing::new(if dev {
        setting("HOUSEFILE_DATABASE_URL")?
    } else {
        fs::read_to_string(setting("HOUSEFILE_DATABASE_URL_FILE")?)
            .map_err(|_| "Cannot read database URL")?
    });
    let db = database_url
        .trim()
        .parse::<PgConnectOptions>()
        .map_err(|_| "Invalid PostgreSQL configuration")?;
    if db.get_socket().is_none() && !matches!(db.get_ssl_mode(), PgSslMode::VerifyFull) {
        return Err("Use a private Unix socket or PostgreSQL sslmode=verify-full");
    }
    drop(database_url);
    let pool = PgPoolOptions::new()
        .max_connections(8)
        .acquire_timeout(Duration::from_secs(3))
        .connect_with(db.application_name("housefile").options([
            ("statement_timeout", "8000"),
            ("lock_timeout", "3000"),
            ("idle_in_transaction_session_timeout", "15000"),
            ("search_path", "pg_catalog"),
        ]))
        .await
        .map_err(|_| "PostgreSQL connection failed")?;
    if !store::ready(&pool, &vault).await {
        return Err("Check database privileges, schema and key fingerprint");
    }
    let app = Arc::new(Service {
        pool,
        vault,
        verifier,
        origin,
        host,
        rate: Mutex::new(Window::new()),
        slots: Semaphore::new(24),
        scans: Arc::new(Semaphore::new(2)),
    });
    let listener = TcpListener::bind(("127.0.0.1", port))
        .await
        .map_err(|_| "Cannot bind loopback listener")?;
    tracing::info!(port, "housefile ready");
    axum::serve(listener, router(app))
        .with_graceful_shutdown(shutdown())
        .await
        .map_err(|_| "Listener failed")
}
