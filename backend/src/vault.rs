use aws_lc_rs::aead::{AES_256_GCM, Aad, Nonce, RandomizedNonceKey};
use serde::{Serialize, de::DeserializeOwned};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::error::{Error, Result};

pub struct Vault {
    key: RandomizedNonceKey,
    pub key_hash: Vec<u8>,
}

#[derive(Clone, Copy)]
pub struct Location(pub Uuid, pub i64, pub &'static str, pub i64);

impl Location {
    fn aad(self) -> Aad<String> {
        Aad::from(format!(
            "housefile/1/{}/{}/{}/{}",
            self.0, self.1, self.2, self.3
        ))
    }
}

impl Vault {
    pub fn new(bytes: &[u8]) -> Result<Self> {
        if bytes.len() != 32 || bytes.iter().all(|b| *b == bytes[0]) {
            return Err(Error::Internal);
        }
        let key = RandomizedNonceKey::new(&AES_256_GCM, bytes).map_err(|_| Error::Internal)?;
        let key_hash = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, bytes)
            .as_ref()
            .to_vec();
        Ok(Self { key, key_hash })
    }

    pub fn encode(&self, path: Location, value: &impl Serialize) -> Result<Vec<u8>> {
        self.seal(
            path,
            serde_json::to_vec(value).map_err(|_| Error::Internal)?,
        )
    }

    pub fn decode<T: DeserializeOwned>(&self, path: Location, data: Vec<u8>) -> Result<T> {
        let clear = Zeroizing::new(self.open(path, data)?);
        serde_json::from_slice(&clear).map_err(|_| Error::Internal)
    }

    pub fn seal(&self, path: Location, mut data: Vec<u8>) -> Result<Vec<u8>> {
        let nonce = self
            .key
            .seal_in_place_append_tag(path.aad(), &mut data)
            .map_err(|_| Error::Internal)?;
        data.extend_from_slice(nonce.as_ref());
        Ok(data)
    }

    pub fn open(&self, path: Location, mut data: Vec<u8>) -> Result<Vec<u8>> {
        let offset = data
            .len()
            .checked_sub(AES_256_GCM.nonce_len())
            .ok_or(Error::Internal)?;
        let (body, suffix) = data.split_at_mut(offset);
        let nonce = Nonce::try_assume_unique_for_key(suffix).map_err(|_| Error::Internal)?;
        let size = self
            .key
            .open_in_place(nonce, path.aad(), body)
            .map_err(|_| Error::Internal)?
            .len();
        data.truncate(size);
        Ok(data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn authenticates_record_context_and_rejects_damaged_data() {
        let mut key = [0u8; 32];
        aws_lc_rs::rand::fill(&mut key).unwrap();
        let v = Vault::new(&key).unwrap();
        let loc = Location(Uuid::new_v4(), 12, "original", 35);
        let mut stored = v.seal(loc, b"private".to_vec()).unwrap();
        assert_eq!(v.open(loc, stored.clone()).unwrap(), b"private");
        for other in [
            Location(Uuid::new_v4(), 12, "original", 35),
            Location(loc.0, 13, "original", 35),
            Location(loc.0, 12, "metadata", 35),
            Location(loc.0, 12, "original", 36),
        ] {
            assert!(v.open(other, stored.clone()).is_err());
        }
        stored[0] ^= 1;
        assert!(v.open(loc, stored).is_err());
        assert!(v.open(loc, vec![]).is_err());
    }
}
