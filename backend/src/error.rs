use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug)]
pub enum Error {
    Invalid(&'static str),
    Unauthorized,
    Forbidden,
    Missing,
    Stale,
    Limited,
    Unavailable,
    Internal,
}

impl From<&'static str> for Error {
    fn from(message: &'static str) -> Self {
        Self::Invalid(message)
    }
}

impl From<sqlx::Error> for Error {
    fn from(error: sqlx::Error) -> Self {
        if let sqlx::Error::Database(ref db) = error {
            let code = db.code();
            tracing::warn!(sqlstate=?code,"database request failed");
            return match code.as_deref() {
                Some("40001" | "40P01") => Self::Stale,
                Some("42501") => Self::Forbidden,
                _ => Self::Internal,
            };
        }
        if matches!(error, sqlx::Error::RowNotFound) {
            Self::Missing
        } else {
            Self::Unavailable
        }
    }
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let (status, message) = match self {
            Self::Invalid(msg) => (StatusCode::BAD_REQUEST, msg),
            Self::Unauthorized => (
                StatusCode::UNAUTHORIZED,
                "Sign in with a valid access token.",
            ),
            Self::Forbidden => (StatusCode::FORBIDDEN, "Access denied."),
            Self::Missing => (StatusCode::NOT_FOUND, "Record not found."),
            Self::Stale => (
                StatusCode::CONFLICT,
                "Reload the property before saving your changes.",
            ),
            Self::Limited => (
                StatusCode::TOO_MANY_REQUESTS,
                "Too many requests. Try again in a minute.",
            ),
            Self::Unavailable => (
                StatusCode::SERVICE_UNAVAILABLE,
                "Housefile is temporarily unavailable.",
            ),
            Self::Internal => (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not process this request.",
            ),
        };
        let mut response = (status, Json(json!({"error":message}))).into_response();
        if status == StatusCode::UNAUTHORIZED {
            response
                .headers_mut()
                .insert("www-authenticate", "Bearer".parse().unwrap());
        }
        response
    }
}
