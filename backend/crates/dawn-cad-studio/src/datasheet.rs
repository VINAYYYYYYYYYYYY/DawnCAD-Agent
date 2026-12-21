//! Local zero-bill PDF datasheet extraction.
//!
//! The Studio reads an uploaded vendor PDF datasheet locally by piping the
//! bytes to `pdftotext` on stdin (never through a shell or a temporary file),
//! keeps the extracted text bounded, and pulls the engineering specification
//! lines the design agent can rely on. When `pdftotext` is absent or the PDF
//! yields no readable text, the extractor refuses honestly: it never invents a
//! specification line.

use std::collections::HashSet;
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration;

use regex::Regex;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

/// The largest PDF datasheet upload accepted, in bytes (10 MiB).
pub const MAX_DATASHEET_BYTES: usize = 10 * 1024 * 1024;
/// The largest `pdftotext` stdout the extractor keeps, in bytes (512 KiB).
pub const MAX_DATASHEET_OUTPUT_BYTES: usize = 512 * 1024;
/// The wall-clock budget of one local `pdftotext` extraction.
pub const PDFTOTEXT_TIMEOUT: Duration = Duration::from_secs(5);
/// The largest number of extracted specification lines.
pub const MAX_SPECS: usize = 24;
/// The largest length of one extracted specification line, in characters.
pub const MAX_SPEC_CHARS: usize = 240;
/// The largest length of the extracted datasheet excerpt, in characters.
pub const MAX_EXCERPT_CHARS: usize = 1500;
/// The largest accepted datasheet filename, in characters.
pub const MAX_FILENAME_CHARS: usize = 128;
/// The filename used when no usable name was supplied.
pub const DEFAULT_FILENAME: &str = "datasheet.pdf";

/// The extracted engineering content of one uploaded PDF datasheet.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DatasheetResponse {
    pub filename: String,
    pub page_count: u32,
    pub specs: Vec<String>,
    pub excerpt: String,
}

/// Why a PDF datasheet could not be extracted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DatasheetError {
    /// The request body was empty.
    Empty,
    /// The PDF exceeds [`MAX_DATASHEET_BYTES`].
    TooLarge,
    /// The body does not start with the `%PDF-` header.
    NotPdf,
    /// `pdftotext` is not installed or not on `PATH`.
    PdftotextUnavailable,
    /// `pdftotext` exceeded [`PDFTOTEXT_TIMEOUT`].
    Timeout,
    /// `pdftotext` could not be started or failed without usable text.
    ExtractionFailed,
    /// The PDF yielded no readable text (for example an image-only scan).
    Unreadable,
}

impl DatasheetError {
    /// The HTTP status of the honest refusal.
    #[must_use]
    pub fn status(self) -> u16 {
        match self {
            Self::TooLarge => 413,
            Self::Empty
            | Self::NotPdf
            | Self::PdftotextUnavailable
            | Self::Timeout
            | Self::ExtractionFailed
            | Self::Unreadable => 422,
        }
    }

    /// The stable machine-readable error code.
    #[must_use]
    pub fn code(self) -> &'static str {
        match self {
            Self::TooLarge => "payload_too_large",
            Self::Empty | Self::NotPdf => "invalid_pdf",
            Self::PdftotextUnavailable
            | Self::Timeout
            | Self::ExtractionFailed
            | Self::Unreadable => "datasheet_unreadable",
        }
    }

    /// The bounded human-readable refusal message.
    #[must_use]
    pub fn message(self) -> &'static str {
        match self {
            Self::Empty => "the uploaded PDF is empty",
            Self::TooLarge => "the PDF datasheet exceeds the 10 MiB upload limit",
            Self::NotPdf => "the uploaded file is not a PDF: the %PDF- header is missing",
            Self::PdftotextUnavailable => {
                "the PDF datasheet could not be read: pdftotext is not installed; install poppler-utils and retry"
            }
            Self::Timeout => {
                "the PDF datasheet could not be read: pdftotext timed out; try a smaller or text-based PDF"
            }
            Self::ExtractionFailed => {
                "the PDF datasheet could not be read by pdftotext; verify the PDF is valid and retry"
            }
            Self::Unreadable => {
                "the PDF datasheet has no extractable text; upload a text-based PDF or OCR the scan first"
            }
        }
    }

    /// One actionable detail line for the Studio error envelope.
    #[must_use]
    pub fn detail(self) -> &'static str {
        match self {
            Self::Empty => "the request body is empty; upload a PDF datasheet",
            Self::TooLarge => "the upload must not exceed 10485760 bytes",
            Self::NotPdf => "the first bytes of the upload must be %PDF-",
            Self::PdftotextUnavailable => {
                "pdftotext was not found on PATH; install poppler-utils to extract PDF datasheets locally"
            }
            Self::Timeout => "pdftotext exceeded the 5 s extraction timeout",
            Self::ExtractionFailed => "pdftotext exited without usable text",
            Self::Unreadable => {
                "pdftotext returned no readable text; a scanned image-only PDF needs OCR before upload"
            }
        }
    }
}

impl std::fmt::Display for DatasheetError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.message())
    }
}

impl std::error::Error for DatasheetError {}

/// Validate the raw upload: non-empty, at most 10 MiB, and a PDF header.
///
/// # Errors
///
/// Returns [`DatasheetError::Empty`], [`DatasheetError::TooLarge`] or
/// [`DatasheetError::NotPdf`] when the bytes are not an acceptable upload.
pub fn validate_pdf(bytes: &[u8]) -> Result<(), DatasheetError> {
    if bytes.is_empty() {
        return Err(DatasheetError::Empty);
    }
    if bytes.len() > MAX_DATASHEET_BYTES {
        return Err(DatasheetError::TooLarge);
    }
    if !bytes.starts_with(b"%PDF-") {
        return Err(DatasheetError::NotPdf);
    }
    Ok(())
}

/// Sanitize a datasheet filename: last path segment only, no control
/// characters, at most 128 characters, falling back to `datasheet.pdf`.
#[must_use]
pub fn sanitize_filename(raw: Option<&str>) -> String {
    let Some(raw) = raw else {
        return DEFAULT_FILENAME.to_owned();
    };
    let segment = raw.rsplit(['/', '\\']).next().unwrap_or(raw);
    let cleaned: String = segment.chars().filter(|character| !character.is_control()).collect();
    let trimmed = cleaned.trim();
    let bounded: String = trimmed.chars().take(MAX_FILENAME_CHARS).collect();
    let bounded = bounded.trim();
    if bounded.is_empty() || bounded == "." || bounded == ".." {
        DEFAULT_FILENAME.to_owned()
    } else {
        bounded.to_owned()
    }
}

/// Extract the sanitized `filename` query parameter of the datasheet route.
#[must_use]
pub fn filename_from_query(query: Option<&str>) -> String {
    let Some(query) = query else {
        return DEFAULT_FILENAME.to_owned();
    };
    for pair in query.split('&') {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        if key == "filename" {
            let decoded = percent_decode(&value.replace('+', " "));
            return sanitize_filename(Some(&decoded));
        }
    }
    DEFAULT_FILENAME.to_owned()
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let (Some(high), Some(low)) =
                (hex_value(bytes[index + 1]), hex_value(bytes[index + 2]))
            {
                decoded.push((high << 4) | low);
                index += 3;
                continue;
            }
        }
        decoded.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Count the pages `pdftotext -layout` emitted, using its form-feed breaks.
#[must_use]
pub fn count_pages_from_text(text: &str) -> u32 {
    let pages = text
        .split('\u{000c}')
        .filter(|page| page.chars().any(|character| !character.is_whitespace()))
        .count();
    let pages = if pages == 0 { 1 } else { pages };
    u32::try_from(pages).unwrap_or(u32::MAX).min(10_000)
}

fn unit_regex() -> &'static Regex {
    static UNIT: OnceLock<Regex> = OnceLock::new();
    UNIT.get_or_init(|| {
        Regex::new(
            r"(?ix)
            (?:
                \d+(?:[.,]\d+)?\s*(?:mm|cm|µm|um|mpa|gpa|kpa|kn|nm|n|kg|rpm|hz|kw|w|v|mv|a|ma)\b
                | \d+(?:[.,]\d+)?\s*°\s*c
                | \d+(?:[.,]\d+)?\s*n\s*[·•.\-]?\s*m\b
            )",
        )
        .expect("valid engineering unit regex")
    })
}

fn thread_regex() -> &'static Regex {
    static THREAD: OnceLock<Regex> = OnceLock::new();
    THREAD.get_or_init(|| {
        Regex::new(r"(?i)\bM(?:[3-9]|1[0-9]|2[0-4])(?:\.\d+)?\b")
            .expect("valid metric thread regex")
    })
}

fn load_regex() -> &'static Regex {
    static LOAD: OnceLock<Regex> = OnceLock::new();
    LOAD.get_or_init(|| {
        Regex::new(
            r"(?i)(?:\b(?:dynamic|static|basic|rated|radial|axial)\s+load\b|\bload\s+(?:ratings?|capacity)\b|\bC0\b|\bCr\b|\bC\s*=)",
        )
        .expect("valid load rating regex")
    })
}

fn clean_line(raw: &str) -> String {
    let filtered: String = raw
        .chars()
        .map(|character| if character.is_control() { ' ' } else { character })
        .collect();
    filtered.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn line_is_spec(line: &str) -> bool {
    if !line.chars().any(|character| character.is_ascii_digit()) {
        return false;
    }
    unit_regex().is_match(line)
        || line.contains('Ø')
        || line.contains('ø')
        || line.contains('⌀')
        || line.contains('±')
        || line.contains('°')
        || thread_regex().is_match(line)
        || load_regex().is_match(line)
}

/// Pull bounded engineering specification lines out of extracted PDF text.
///
/// A line is kept when it carries a number and an engineering signal: a unit
/// (`mm`, `N`, `Nm`, `MPa`, `V`, `A`, `RPM`, `kg`, `°C`), a diameter/tolerance
/// symbol (`Ø`, `±`), a metric thread size (`M3`–`M24`), or a load rating.
/// Lines are deduplicated, capped at [`MAX_SPECS`] and bounded to
/// [`MAX_SPEC_CHARS`] characters each; control characters are removed.
#[must_use]
pub fn extract_specs(text: &str) -> Vec<String> {
    let mut specs = Vec::new();
    let mut seen = HashSet::new();
    for raw in text.split(['\n', '\r', '\u{000c}']) {
        let line = clean_line(raw);
        if line.is_empty() || !line_is_spec(&line) {
            continue;
        }
        let bounded: String = line.chars().take(MAX_SPEC_CHARS).collect();
        let bounded = bounded.trim().to_owned();
        if bounded.is_empty() {
            continue;
        }
        if !seen.insert(bounded.to_ascii_lowercase()) {
            continue;
        }
        specs.push(bounded);
        if specs.len() >= MAX_SPECS {
            break;
        }
    }
    specs
}

/// Build the bounded plain-text excerpt (at most [`MAX_EXCERPT_CHARS`]).
#[must_use]
pub fn build_excerpt(text: &str) -> String {
    let mut lines = Vec::new();
    for raw in text.split(['\n', '\r', '\u{000c}']) {
        let line = clean_line(raw);
        if !line.is_empty() {
            lines.push(line);
        }
    }
    let joined = lines.join("\n");
    let bounded: String = joined.chars().take(MAX_EXCERPT_CHARS).collect();
    bounded.trim().to_owned()
}

async fn run_pdftotext(pdf: &[u8]) -> Result<String, DatasheetError> {
    let mut command = Command::new("pdftotext");
    command
        .args(["-layout", "-", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = command.spawn().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            DatasheetError::PdftotextUnavailable
        } else {
            DatasheetError::ExtractionFailed
        }
    })?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or(DatasheetError::ExtractionFailed)?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or(DatasheetError::ExtractionFailed)?;
    let input = pdf.to_vec();
    let writer = tokio::spawn(async move {
        let _ = stdin.write_all(&input).await;
        let _ = stdin.shutdown().await;
    });
    let mut output = Vec::new();
    let mut buffer = [0_u8; 8_192];
    let mut truncated = false;
    loop {
        match stdout.read(&mut buffer).await {
            Ok(0) => break,
            Ok(read) => {
                let remaining = MAX_DATASHEET_OUTPUT_BYTES.saturating_sub(output.len());
                if read > remaining {
                    output.extend_from_slice(&buffer[..remaining]);
                    truncated = true;
                    break;
                }
                output.extend_from_slice(&buffer[..read]);
            }
            Err(_) => {
                let _ = child.kill().await;
                let _ = writer.await;
                return Err(DatasheetError::ExtractionFailed);
            }
        }
    }
    drop(stdout);
    if truncated {
        let _ = child.kill().await;
    }
    let _ = writer.await;
    let status = child
        .wait()
        .await
        .map_err(|_| DatasheetError::ExtractionFailed)?;
    let text = String::from_utf8_lossy(&output).into_owned();
    if text.trim().is_empty() {
        if status.success() {
            return Err(DatasheetError::Unreadable);
        }
        return Err(DatasheetError::ExtractionFailed);
    }
    Ok(text)
}

/// Extract one uploaded PDF datasheet locally with `pdftotext`.
///
/// The PDF bytes are written to `pdftotext`'s stdin; no user string ever
/// reaches a shell or the command line. The extraction is bounded to 5 s and
/// 512 KiB of stdout, and the child is killed when dropped or timed out.
///
/// # Errors
///
/// Returns a [`DatasheetError`] when the upload is not a PDF, `pdftotext` is
/// unavailable, the extraction times out, or no readable text was produced.
pub async fn extract_datasheet(
    pdf: &[u8],
    filename: Option<&str>,
) -> Result<DatasheetResponse, DatasheetError> {
    validate_pdf(pdf)?;
    let text = match tokio::time::timeout(PDFTOTEXT_TIMEOUT, run_pdftotext(pdf)).await {
        Ok(result) => result?,
        Err(_) => return Err(DatasheetError::Timeout),
    };
    let excerpt = build_excerpt(&text);
    if excerpt.is_empty() {
        return Err(DatasheetError::Unreadable);
    }
    Ok(DatasheetResponse {
        filename: sanitize_filename(filename),
        page_count: count_pages_from_text(&text),
        specs: extract_specs(&text),
        excerpt,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pdf_validation_checks_header_size_and_emptiness() {
        assert_eq!(validate_pdf(b""), Err(DatasheetError::Empty));
        assert_eq!(validate_pdf(b"not a pdf"), Err(DatasheetError::NotPdf));
        assert_eq!(validate_pdf(b" %PDF-1.7"), Err(DatasheetError::NotPdf));
        assert!(validate_pdf(b"%PDF-1.7\n").is_ok());
        assert_eq!(
            validate_pdf(&vec![b'%'; MAX_DATASHEET_BYTES + 1]),
            Err(DatasheetError::TooLarge)
        );
        let mut oversized = vec![b'x'; MAX_DATASHEET_BYTES + 1];
        oversized[..5].copy_from_slice(b"%PDF-");
        assert_eq!(validate_pdf(&oversized), Err(DatasheetError::TooLarge));
        assert_eq!(DatasheetError::PdftotextUnavailable.status(), 422);
        assert_eq!(
            DatasheetError::PdftotextUnavailable.code(),
            "datasheet_unreadable"
        );
        assert!(
            DatasheetError::PdftotextUnavailable
                .detail()
                .contains("pdftotext")
        );
    }

    #[test]
    fn specs_extract_units_threads_symbols_and_load_ratings() {
        let text = "\
SKF 6204 deep groove ball bearing
Bore diameter d = 20 mm
Outside diameter D = 47 mm
Width B = 14 mm
Dynamic load rating C = 12.7 kN
Static load rating C0 = 6.55 kN
Mounting: 4x M5 on 47.14 mm centres
Pilot boss Ø22.0 ± 0.1 mm
Supply 24 V DC, 1.5 A, 3000 RPM
Mass 0.35 kg, operating range -20 °C to 80 °C
Torque 0.45 Nm
This prose line has no engineering units at all.
";
        let specs = extract_specs(text);
        for expected in [
            "Bore diameter d = 20 mm",
            "Outside diameter D = 47 mm",
            "Width B = 14 mm",
            "Dynamic load rating C = 12.7 kN",
            "Static load rating C0 = 6.55 kN",
            "Mounting: 4x M5 on 47.14 mm centres",
            "Pilot boss Ø22.0 ± 0.1 mm",
            "Supply 24 V DC, 1.5 A, 3000 RPM",
            "Mass 0.35 kg, operating range -20 °C to 80 °C",
            "Torque 0.45 Nm",
        ] {
            assert!(specs.contains(&expected.to_owned()), "missing {expected:?} in {specs:?}");
        }
        assert!(!specs.iter().any(|line| line.contains("prose line")));
        assert!(!specs.iter().any(|line| line.contains("SKF 6204 deep")));
    }

    #[test]
    fn specs_are_bounded_deduplicated_and_stripped_of_controls() {
        let mut text = String::new();
        for index in 0..40 {
            text.push_str(&format!("Dimension {index} = {index} mm\u{0007}\n"));
        }
        text.push_str("Dimension 0 = 0 mm\n");
        let specs = extract_specs(&text);
        assert_eq!(specs.len(), MAX_SPECS);
        assert!(specs.iter().all(|spec| spec.chars().count() <= MAX_SPEC_CHARS));
        assert!(specs.iter().all(|spec| !spec.chars().any(char::is_control)));
        assert_eq!(specs[0], "Dimension 0 = 0 mm");

        let long = format!("{} mm", "9".repeat(400));
        let bounded = extract_specs(&long);
        assert_eq!(bounded.len(), 1);
        assert_eq!(bounded[0].chars().count(), MAX_SPEC_CHARS);
    }

    #[test]
    fn excerpt_is_bounded_clean_and_page_count_uses_form_feeds() {
        let text = "Page one\nBore 20 mm\u{000c}Page two\nWidth 14 mm\u{000c}";
        assert_eq!(count_pages_from_text(text), 2);
        assert_eq!(count_pages_from_text("only one page"), 1);
        assert_eq!(count_pages_from_text("  \u{000c} \u{000c}"), 1);
        let excerpt = build_excerpt(text);
        assert!(excerpt.contains("Page one\nBore 20 mm\nPage two\nWidth 14 mm"));
        assert!(!excerpt.contains('\u{000c}'));
        assert!(excerpt.chars().count() <= MAX_EXCERPT_CHARS);
        let long = "word ".repeat(1000);
        let bounded = build_excerpt(&long);
        assert!(bounded.chars().count() <= MAX_EXCERPT_CHARS);
        assert!(bounded.chars().count() >= MAX_EXCERPT_CHARS - 1);
    }

    #[test]
    fn filenames_are_sanitized_and_query_decoded() {
        assert_eq!(sanitize_filename(None), "datasheet.pdf");
        assert_eq!(sanitize_filename(Some("  ")), "datasheet.pdf");
        assert_eq!(sanitize_filename(Some("../../etc/passwd.pdf")), "passwd.pdf");
        assert_eq!(sanitize_filename(Some("skf\n6204.pdf")), "skf6204.pdf");
        assert_eq!(
            sanitize_filename(Some(&"x".repeat(200))).chars().count(),
            MAX_FILENAME_CHARS
        );
        assert_eq!(
            filename_from_query(Some("foo=1&filename=skf-6204.pdf")),
            "skf-6204.pdf"
        );
        assert_eq!(
            filename_from_query(Some("filename=skf%206204.pdf")),
            "skf 6204.pdf"
        );
        assert_eq!(filename_from_query(Some("other=1")), "datasheet.pdf");
        assert_eq!(filename_from_query(None), "datasheet.pdf");
    }

    #[tokio::test]
    async fn extract_rejects_non_pdf_before_spawning_pdftotext() {
        let error = extract_datasheet(b"plain text", Some("notes.pdf"))
            .await
            .unwrap_err();
        assert_eq!(error, DatasheetError::NotPdf);
        let empty = extract_datasheet(b"", None).await.unwrap_err();
        assert_eq!(empty, DatasheetError::Empty);
    }

    fn escape_pdf_text(line: &str) -> String {
        line.replace('\\', "\\\\")
            .replace('(', "\\(")
            .replace(')', "\\)")
    }

    fn minimal_pdf(pages: &[&[&str]]) -> Vec<u8> {
        let mut objects: Vec<Vec<u8>> = Vec::new();
        let page_count = pages.len();
        let pages_id = 2usize;
        let font_id = 3usize;
        let page_ids: Vec<usize> = (0..page_count).map(|index| 5 + index * 2).collect();
        objects.push(
            format!("<< /Type /Catalog /Pages {pages_id} 0 R >>").into_bytes(),
        );
        let kids = page_ids
            .iter()
            .map(|id| format!("{id} 0 R"))
            .collect::<Vec<_>>()
            .join(" ");
        objects.push(
            format!(
                "<< /Type /Pages /Kids [{kids}] /Count {page_count} >>"
            )
            .into_bytes(),
        );
        objects.push(
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec(),
        );
        for (index, lines) in pages.iter().enumerate() {
            let content_id = 4 + index * 2;
            let mut stream = String::from("BT\n/F1 12 Tf\n50 750 Td\n14 TL\n");
            for (line_index, line) in lines.iter().enumerate() {
                let escaped = escape_pdf_text(line);
                if line_index == 0 {
                    stream.push_str(&format!("({escaped}) Tj\n"));
                } else {
                    stream.push_str(&format!("T* ({escaped}) Tj\n"));
                }
            }
            stream.push_str("ET\n");
            let content = stream.into_bytes();
            let mut object = format!("<< /Length {} >>\nstream\n", content.len()).into_bytes();
            object.extend_from_slice(&content);
            object.extend_from_slice(b"endstream");
            objects.push(object);
            objects.push(
                format!(
                    "<< /Type /Page /Parent {pages_id} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 {font_id} 0 R >> >> /Contents {content_id} 0 R >>"
                )
                .into_bytes(),
            );
        }
        let mut pdf = b"%PDF-1.4\n".to_vec();
        let mut offsets = Vec::with_capacity(objects.len());
        for (index, object) in objects.iter().enumerate() {
            offsets.push(pdf.len());
            pdf.extend_from_slice(format!("{} 0 obj\n", index + 1).as_bytes());
            pdf.extend_from_slice(object);
            pdf.extend_from_slice(b"\nendobj\n");
        }
        let xref = pdf.len();
        pdf.extend_from_slice(
            format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes(),
        );
        for offset in offsets {
            pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
        }
        pdf.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
                objects.len() + 1
            )
            .as_bytes(),
        );
        pdf
    }

    #[tokio::test]
    async fn extract_reads_real_pdf_when_pdftotext_is_available() {
        let probe = Command::new("pdftotext")
            .arg("-v")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .await;
        if probe.is_err() {
            return;
        }
        let pdf = minimal_pdf(&[
            &[
                "SKF 6204 deep groove ball bearing",
                "Bore diameter d = 20 mm",
                "Outside diameter D = 47 mm",
                "Width B = 14 mm",
            ],
            &[
                "Dynamic load rating C = 12.7 kN",
                "Mounting 4x M5",
                "Supply 24 V DC 1.5 A 3000 RPM",
            ],
        ]);
        let response = extract_datasheet(&pdf, Some("skf-6204.pdf"))
            .await
            .expect("extract");
        assert_eq!(response.filename, "skf-6204.pdf");
        assert_eq!(
            filename_from_query(Some("filename=motor%2Bdrive+spec.pdf")),
            "motor+drive spec.pdf"
        );
        assert_eq!(response.page_count, 2);
        for expected in [
            "Bore diameter d = 20 mm",
            "Outside diameter D = 47 mm",
            "Width B = 14 mm",
            "Dynamic load rating C = 12.7 kN",
            "Supply 24 V DC 1.5 A 3000 RPM",
        ] {
            assert!(
                response.specs.contains(&expected.to_owned()),
                "missing {expected:?} in {:?}",
                response.specs
            );
        }
        assert!(response.excerpt.contains("Bore diameter d = 20 mm"));
        assert!(response.excerpt.chars().count() <= MAX_EXCERPT_CHARS);

        let blank = minimal_pdf(&[&[]]);
        assert_eq!(
            extract_datasheet(&blank, None).await.unwrap_err(),
            DatasheetError::Unreadable
        );
    }
}
