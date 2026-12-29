use std::{
    io::{Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
    sync::LazyLock,
    thread,
    time::{Duration, Instant},
};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    error::{Error, Result},
    intake,
};

const WORKER: &str = include_str!("pdf_worker.py");
const LIMIT: usize = 1024 * 1024;
const MAGIC: &[u8] = b"\0HFPDF\x01";
const UNREADABLE: Error =
    Error::Invalid("Could not read the PDF. Check for damage or password protection.");
const UNAVAILABLE: Error =
    Error::Invalid("PDF import is unavailable. Install the local PDF worker or use a text file.");
const TOO_LARGE: Error =
    Error::Invalid("PDF exceeds the page, text or image limit. Split the document.");
const TIMED_OUT: Error =
    Error::Invalid("PDF processing took too long. Split the document and try again.");

#[derive(Deserialize)]
struct Probe {
    ocr: Vec<String>,
}

static CONFIG: LazyLock<Option<(PathBuf, Probe)>> = LazyLock::new(|| {
    let path = PathBuf::from(std::env::var_os("HOUSEFILE_PDF_PYTHON")?);
    if !path.is_absolute() || !path.is_file() {
        return None;
    }
    let probe = run(&path, None).ok()?;
    Some((path, serde_json::from_slice(&probe).ok()?))
});

pub fn pdf_capabilities() -> Value {
    match &*CONFIG {
        Some((_, probe)) => json!({"enabled":true, "ocr":probe.ocr}),
        None => json!({"enabled":false, "ocr":[]}),
    }
}

// The parser receives the document through a pipe and inherits no service configuration.
fn run(python: &std::path::Path, input: Option<&[u8]>) -> Result<Vec<u8>> {
    let mut cmd = Command::new(python);
    cmd.env_clear()
        .env("OMP_THREAD_LIMIT", "1")
        .args(["-I", "-B", "-c", WORKER])
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let timeout = if input.is_some() {
        Duration::from_secs(18)
    } else {
        cmd.arg("probe");
        Duration::from_secs(4)
    };
    let mut child = cmd.spawn().map_err(|_| UNAVAILABLE)?;
    let deadline = Instant::now() + timeout;
    let mut stdin = child.stdin.take().ok_or(Error::Internal)?;
    let stdout = child.stdout.take().ok_or(Error::Internal)?;
    let cap = 2 * LIMIT + 4096;
    thread::scope(|s| {
        // Drain both pipes while polling, including inputs larger than the pipe buffer.
        let send = s.spawn(move || stdin.write_all(input.unwrap_or_default()));
        let recv = s.spawn(move || {
            let mut data = Vec::new();
            stdout.take((cap + 1) as u64).read_to_end(&mut data)?;
            Ok::<_, std::io::Error>(data)
        });
        let code = loop {
            match child.try_wait() {
                Ok(Some(exit)) => break exit.code(),
                Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(15)),
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(TIMED_OUT);
                }
            }
        };
        match code {
            Some(0) => {}
            Some(21) => {
                return Err(Error::Invalid(
                    "This scan needs local OCR. Install Tesseract with a supported language or use a searchable PDF.",
                ));
            }
            Some(22) => return Err(TOO_LARGE),
            Some(23) => return Err(TIMED_OUT),
            Some(24) => {
                return Err(Error::Invalid(
                    "A page has no readable text. Check the scan or remove blank pages.",
                ));
            }
            Some(25) => return Err(UNAVAILABLE),
            _ => return Err(UNREADABLE),
        }
        send.join()
            .map_err(|_| Error::Internal)?
            .map_err(|_| UNREADABLE)?;
        let output = recv
            .join()
            .map_err(|_| Error::Internal)?
            .map_err(|_| UNREADABLE)?;
        if output.len() > cap {
            return Err(TOO_LARGE);
        }
        Ok(output)
    })
}

#[derive(Deserialize)]
struct Extracted {
    pages: Vec<String>,
    ocr_pages: Vec<u8>,
}

pub(super) fn prepare(name: &str, bytes: Vec<u8>) -> Result<(Vec<u8>, intake::Suggestion)> {
    let Some((stem, extension)) = name.rsplit_once('.') else {
        return Err(Error::Invalid("Choose a PDF, TXT or Markdown file."));
    };
    if !extension.eq_ignore_ascii_case("pdf") {
        let suggestion = intake::inspect(name, &bytes)?;
        return Ok((bytes, suggestion));
    }
    if name.chars().count() > 180
        || !(1..=LIMIT).contains(&bytes.len())
        || !bytes.starts_with(b"%PDF-")
        || !bytes.trim_ascii_end().ends_with(b"%%EOF")
    {
        return Err(UNREADABLE);
    }
    let (python, _) = CONFIG.as_ref().ok_or(UNAVAILABLE)?;
    let output = run(python, Some(&bytes))?;
    let extracted: Extracted = serde_json::from_slice(&output).map_err(|_| UNREADABLE)?;
    let text = extracted.pages.join("\x0c");
    if !(1..=100).contains(&extracted.pages.len())
        || extracted.pages.iter().any(|p| p.contains('\x0c'))
        || text.len() > LIMIT
        || extracted
            .ocr_pages
            .iter()
            .any(|p| *p == 0 || usize::from(*p) > extracted.pages.len())
        || extracted
            .ocr_pages
            .windows(2)
            .any(|pair| pair[0] >= pair[1])
    {
        return Err(UNREADABLE);
    }
    let mut suggestion = intake::inspect(&format!("{stem}.txt"), text.as_bytes())?;
    if !extracted.ocr_pages.is_empty() {
        suggestion
            .reason
            .push_str(" Check OCR text against the original.");
    }

    // The NUL-prefixed version marker cannot collide with accepted legacy text.
    // Authenticate the original, page labels and search text in one encrypted record.
    let mut stored = Vec::with_capacity(bytes.len() + text.len() + 112);
    stored.extend_from_slice(MAGIC);
    stored.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    stored.push(extracted.ocr_pages.len() as u8);
    stored.extend_from_slice(&extracted.ocr_pages);
    stored.extend_from_slice(&bytes);
    stored.extend_from_slice(text.as_bytes());
    Ok((stored, suggestion))
}

pub(super) struct Contents<'a> {
    raw: &'a [u8],
    pub(super) text: &'a str,
    pub(super) ocr_pages: &'a [u8],
}

pub(super) fn unpack(data: &[u8]) -> Result<Contents<'_>> {
    let (raw, text, ocr_pages) = if let Some(rest) = data.strip_prefix(MAGIC) {
        let (size, rest) = rest.split_first_chunk::<4>().ok_or(Error::Internal)?;
        let (count, rest) = rest.split_first().ok_or(Error::Internal)?;
        let (ocr, rest) = rest
            .split_at_checked(usize::from(*count))
            .ok_or(Error::Internal)?;
        let (original, text) = rest
            .split_at_checked(u32::from_be_bytes(*size) as usize)
            .ok_or(Error::Internal)?;
        if !original.starts_with(b"%PDF-") || text.is_empty() {
            return Err(Error::Internal);
        }
        (original, text, ocr)
    } else {
        (data, data, &[][..])
    };
    Ok(Contents {
        raw,
        text: std::str::from_utf8(text).map_err(|_| Error::Internal)?,
        ocr_pages,
    })
}

pub fn original_bytes(data: Vec<u8>) -> Result<(Vec<u8>, &'static str)> {
    if data.starts_with(MAGIC) {
        Ok((unpack(&data)?.raw.to_vec(), "pdf"))
    } else {
        Ok((data, "txt"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_and_markdown_stay_byte_identical() {
        let bytes = b"Unit 5\r\n\x0cPage 2";
        let (stored, _) = prepare("Lease.md", bytes.to_vec()).unwrap();
        assert_eq!(&stored, bytes);
        assert_eq!(unpack(&stored).unwrap().text.as_bytes(), bytes);
        assert_eq!(original_bytes(stored).unwrap(), (bytes.to_vec(), "txt"));
    }

    #[test]
    fn pdf_original_and_extraction_are_distinct() {
        let mut container = MAGIC.to_vec();
        container.extend_from_slice(b"\0\0\0\x08\x01\x02%PDF-1.7Lease\x0cScanned amendment");
        let result = unpack(&container).unwrap();
        assert_eq!(result.raw, b"%PDF-1.7");
        assert_eq!(result.ocr_pages, [2]);
        assert_eq!(result.text, "Lease\x0cScanned amendment");
        for len in MAGIC.len()..MAGIC.len() + 14 {
            assert!(unpack(&container[..len]).is_err());
        }
        assert_eq!(
            original_bytes(container).unwrap(),
            (b"%PDF-1.7".to_vec(), "pdf")
        );
    }
}
