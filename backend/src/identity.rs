use aws_lc_rs::rsa::PublicKey;
use axum::http::Uri;
use jsonwebtoken::{Algorithm, DecodingKey, DecodingKeyKind, Validation, decode};
use serde::Deserialize;
use time::OffsetDateTime;
use uuid::Uuid;

const MAX_LIFETIME_SECONDS: i64 = 900;

#[derive(Clone)]
pub struct Verifier {
    key: DecodingKey,
    policy: Validation,
}

#[derive(Clone)]
pub struct Principal {
    pub tenant: Uuid,
    pub subject: String,
    pub expires: i64,
}

#[derive(Deserialize)]
struct Claims {
    // The library can match a list of issuers. Housefile requires one issuer string.
    #[serde(rename = "iss")]
    _issuer: String,
    sub: String,
    tenant_id: Uuid,
    amr: Vec<String>,
    iat: i64,
    exp: i64,
    #[serde(default)]
    nbf: i64,
}

impl Verifier {
    pub fn new(issuer: &str, audience: &str, public_pem: &[u8]) -> Result<Self, &'static str> {
        let uri: Uri = issuer.parse().map_err(|_| "Invalid identity issuer")?;
        if uri.scheme_str() != Some("https")
            || uri.host().is_none_or(str::is_empty)
            || uri
                .authority()
                .is_some_and(|authority| authority.as_str().contains('@'))
            || issuer.contains(['?', '#'])
        {
            return Err("Use an HTTPS identity issuer without credentials, query or fragment");
        }
        if audience.is_empty()
            || audience
                .chars()
                .any(|c| c.is_whitespace() || c.is_control())
        {
            return Err("Invalid access token audience");
        }

        let pem = std::str::from_utf8(public_pem)
            .map_err(|_| "Invalid public PEM")?
            .trim();
        if !(pem.starts_with("-----BEGIN PUBLIC KEY-----")
            || pem.starts_with("-----BEGIN RSA PUBLIC KEY-----"))
            || pem.matches("-----BEGIN ").count() != 1
        {
            return Err("Provide exactly one RSA public key");
        }
        let key =
            DecodingKey::from_rsa_pem(pem.as_bytes()).map_err(|_| "Invalid RSA public key")?;
        let DecodingKeyKind::SecretOrDer(der) = key.kind() else {
            return Err("Expected a DER-encoded public key");
        };
        let public = PublicKey::from_der(der).map_err(|_| "Invalid RSA public key")?;
        if !(256..=1024).contains(&public.modulus_len()) {
            return Err("Use an RSA public key of 2048 to 8192 bits");
        }
        let mut policy = Validation::new(Algorithm::RS256);
        policy.set_issuer(&[issuer]);
        policy.set_audience(&[audience]);
        policy.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
        policy.validate_nbf = true;
        policy.leeway = 0;
        Ok(Self { key, policy })
    }

    pub fn verify(&self, bearer_token: &str) -> Option<Principal> {
        if bearer_token.len() > 8192 {
            return None;
        }
        let token = decode::<Claims>(bearer_token, &self.key, &self.policy).ok()?;
        let header = token.header;
        if header.typ.as_deref() != Some("at+jwt")
            || header.crit.is_some()
            || header.enc.is_some()
            || header.zip.is_some()
            || header.jku.is_some()
            || header.jwk.is_some()
            || header.x5u.is_some()
        {
            return None;
        }

        let claims = token.claims;
        let now = OffsetDateTime::now_utc().unix_timestamp();
        if claims.exp <= now
            || claims.iat > now
            || claims.nbf > now
            || !(1..=MAX_LIFETIME_SECONDS).contains(&claims.exp.checked_sub(claims.iat)?)
            || claims.tenant_id.is_nil()
            || claims.sub.is_empty()
            || claims.sub.len() > 255
            || claims.sub.trim() != claims.sub
            || claims.sub.chars().any(char::is_control)
            || !claims.amr.iter().any(|method| method == "mfa")
        {
            return None;
        }
        Some(Principal {
            tenant: claims.tenant_id,
            subject: claims.sub,
            expires: claims.exp,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jsonwebtoken::{EncodingKey, Header, encode};
    use serde_json::{Value, json};
    use std::io::Write;
    use std::process::{Command, Stdio};

    const ISSUER: &str = "https://id.housefile.test";
    const AUDIENCE: &str = "housefile-api";
    const TENANT: &str = "4d6a4b37-3178-4135-9090-5ffda030a228";

    fn keypair() -> (EncodingKey, Vec<u8>) {
        let generated = Command::new("openssl")
            .args([
                "genpkey",
                "-algorithm",
                "RSA",
                "-pkeyopt",
                "rsa_keygen_bits:2048",
            ])
            .output()
            .unwrap();
        assert!(generated.status.success());
        let mut public = Command::new("openssl")
            .args(["pkey", "-pubout"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        public
            .stdin
            .take()
            .unwrap()
            .write_all(&generated.stdout)
            .unwrap();
        let result = public.wait_with_output().unwrap();
        assert!(result.status.success());
        (
            EncodingKey::from_rsa_pem(&generated.stdout).unwrap(),
            result.stdout,
        )
    }

    fn header() -> Header {
        let mut header = Header::new(Algorithm::RS256);
        header.typ = Some("at+jwt".into());
        header
    }

    fn claims(now: i64) -> Value {
        json!({"iss": ISSUER, "aud": AUDIENCE, "sub": "tester", "tenant_id": TENANT,
            "amr": ["pwd", "mfa"], "iat": now, "exp": now + 900})
    }

    #[test]
    fn checks_identity_and_lifetime_before_returning_a_principal() {
        let (key, pem) = keypair();
        let verifier = Verifier::new(ISSUER, AUDIENCE, &pem).unwrap();
        let verify = |claims: &Value| verifier.verify(&encode(&header(), claims, &key).unwrap());
        let now = OffsetDateTime::now_utc().unix_timestamp();
        let mut valid = claims(now);
        valid["roles"] = json!(["admin"]);
        let principal = verify(&valid).unwrap();
        assert_eq!(principal.tenant.to_string(), TENANT);
        assert_eq!(principal.subject, "tester");
        assert_eq!(principal.expires, now + 900);
        valid["aud"] = json!(["other", AUDIENCE]);
        valid["nbf"] = json!(now);
        assert!(verify(&valid).is_some());
        for field in ["iss", "aud", "sub", "tenant_id", "amr", "iat", "exp"] {
            let mut invalid = valid.clone();
            invalid.as_object_mut().unwrap().remove(field);
            assert!(verify(&invalid).is_none(), "missing {field}");
        }
        for (field, value) in [
            ("iss", json!("https://other.test")),
            ("iss", json!([ISSUER])),
            ("aud", json!("other")),
            ("sub", json!("")),
            ("sub", json!("   ")),
            ("sub", json!("alex\nadmin")),
            ("sub", json!("a".repeat(256))),
            ("tenant_id", json!("invalid")),
            ("tenant_id", json!(Uuid::nil())),
            ("amr", json!(["pwd"])),
            ("nbf", json!(now + 60)),
            ("nbf", json!(null)),
            ("iat", json!(now + 60)),
            ("iat", json!(i64::MIN)),
            ("exp", json!(now + 901)),
        ] {
            let mut invalid = valid.clone();
            invalid[field] = value;
            assert!(verify(&invalid).is_none(), "invalid {field}");
        }
        let mut expired = claims(now - 900);
        expired["exp"] = json!(now);
        assert!(verify(&expired).is_none());
    }

    #[test]
    fn pins_key_algorithm_and_token_type() {
        let (key, pem) = keypair();
        let (other_key, _) = keypair();
        let verifier = Verifier::new(ISSUER, AUDIENCE, &pem).unwrap();
        let payload = claims(OffsetDateTime::now_utc().unix_timestamp());
        let accepts = |h: Header, k: &EncodingKey| {
            verifier.verify(&encode(&h, &payload, k).unwrap()).is_some()
        };
        assert!(!accepts(header(), &other_key));
        assert!(!accepts(Header::new(Algorithm::RS256), &key));
        let mut other = header();
        other.alg = Algorithm::RS384;
        assert!(!accepts(other, &key));
        let mut critical = header();
        critical.crit = Some(vec!["custom".into()]);
        assert!(!accepts(critical, &key));
        assert!(verifier.verify("bad token").is_none());
        assert!(Verifier::new("http://example.org", AUDIENCE, &pem).is_err());
        assert!(Verifier::new(ISSUER, "", &pem).is_err());
        assert!(Verifier::new(ISSUER, AUDIENCE, b"invalid").is_err());
        assert!(Verifier::new(ISSUER, AUDIENCE, &[pem.clone(), pem].concat()).is_err());
    }
}
