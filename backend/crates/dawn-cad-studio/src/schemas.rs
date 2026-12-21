//! Request DTOs and Pydantic-compatible validation for the Studio routes.
//!
//! The Python surface uses Pydantic v2 with `extra="forbid"` and
//! `str_strip_whitespace=True` on request models. Plain string fields are
//! stripped before their constraints, enum fields are matched against the
//! raw JSON string, parameter keys are stripped, and every rejected request
//! becomes the flat `invalid_request` envelope with bounded detail strings.

use std::collections::BTreeMap;

use serde_json::{Map, Value};

use crate::errors::{
    FlatError, MAX_VALIDATION_DETAILS, VALIDATION_MESSAGE, safe_detail, truncate_chars,
};
use crate::json_input::{
    JsonInputError, NormalisedJson, decode_json_bytes, normalise_json, original_offset,
};

#[cfg(feature = "native-primitives")]
pub const MAX_PARAMETERS_ENTRIES: usize = 32;
#[cfg(feature = "native-primitives")]
pub const MAX_PARAMETER_KEY_LENGTH: usize = 64;
#[cfg(feature = "native-primitives")]
pub const MAX_PARAMETER_STRING_VALUE_LENGTH: usize = 128;
pub const MAX_PROMPT_LENGTH: usize = 32_768;
/// The largest number of prior messages one chat turn may carry.
pub const MAX_HISTORY_MESSAGES: usize = 24;
/// The longest one prior message may be, in Unicode characters.
pub const MAX_HISTORY_MESSAGE_LENGTH: usize = 32_768;
/// The longest total history one chat turn may carry, in Unicode characters.
pub const MAX_HISTORY_TOTAL_LENGTH: usize = 131_072;
pub const MAX_MODEL_ID_LENGTH: usize = 256;
/// The longest conversation id a chat turn may carry.
pub const MAX_CONVERSATION_ID_LENGTH: usize = 128;
/// The longest one provider option value may be.
pub const MAX_PROVIDER_OPTION_LENGTH: usize = 2_048;
pub const MAX_CAD_PROVIDER_LENGTH: usize = 64;
/// The longest selected-feature text an edit turn may carry.
pub const MAX_FOCUS_LENGTH: usize = 1_024;
/// The number of hex characters of one stored design identifier.
pub const DESIGN_ID_LENGTH: usize = 64;
pub const INTEGRATION_ID_PATTERN: &str = r"^[a-z0-9][a-z0-9._-]{0,63}$";
pub const MODEL_ID_PATTERN: &str = r"^[A-Za-z0-9._:/-]{1,256}$";
pub const CONVERSATION_ID_PATTERN: &str = r"^[A-Za-z0-9._:-]{1,128}$";
pub const CAD_PROVIDER_PATTERN: &str = r"^[a-z0-9][a-z0-9._-]{0,63}$";
const MAX_INTEGER_DIGITS: usize = 4_300;

/// The primitive kinds the Studio mesh generator supports.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PrimitiveKind {
    Box,
    Cylinder,
    Sphere,
}

impl PrimitiveKind {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Box => "box",
            Self::Cylinder => "cylinder",
            Self::Sphere => "sphere",
        }
    }

    #[cfg(feature = "native-primitives")]
    fn from_variant(value: &str) -> Option<Self> {
        match value {
            "box" => Some(Self::Box),
            "cylinder" => Some(Self::Cylinder),
            "sphere" => Some(Self::Sphere),
            _ => None,
        }
    }
}

/// The export formats.
#[cfg(feature = "native-primitives")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExportFormat {
    Stl,
    Step,
}

#[cfg(feature = "native-primitives")]
impl ExportFormat {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stl => "stl",
            Self::Step => "step",
        }
    }

    fn from_variant(value: &str) -> Option<Self> {
        match value {
            "stl" => Some(Self::Stl),
            "step" => Some(Self::Step),
            _ => None,
        }
    }
}

/// A provider id validated against the registry.
///
/// The id is a string, not a closed enum: the registry is the only list of
/// providers, so adding one row there makes the route accept it everywhere.
/// The CLI ids of earlier releases (`codex`, `codex_cli`, `claude_code`,
/// `opencode_cli`, `dsh`) are deliberately absent; a request that names one
/// is refused with [`removed_cli_message`] rather than a generic enum error.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProviderId(&'static str);

impl ProviderId {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        self.0
    }

    /// The registry row of this id.
    #[must_use]
    pub fn spec(self) -> &'static crate::providers::registry::ProviderSpec {
        crate::providers::registry::spec(self.0).expect("a validated provider id")
    }

    fn from_variant(value: &str) -> Option<Self> {
        crate::providers::registry::spec(value).map(|spec| Self(spec.id))
    }
}

/// The CLI provider ids earlier releases saved.
pub const REMOVED_CLI_PROVIDER_IDS: &[&str] =
    &["codex", "codex_cli", "claude_code", "opencode_cli", "dsh"];

/// The refusal detail of a saved CLI provider id.
#[must_use]
pub fn removed_cli_message(provider: &str) -> String {
    format!(
        "body.provider: value_error: the CLI provider '{provider}' was removed; choose an API-key provider"
    )
}

/// Whether `provider` is one of the removed CLI ids.
#[must_use]
pub fn is_removed_cli_provider(provider: &str) -> bool {
    REMOVED_CLI_PROVIDER_IDS.contains(&provider)
}

/// A validated preview request.
#[derive(Debug)]
#[cfg(feature = "native-primitives")]
pub struct PreviewRequest {
    pub kind: PrimitiveKind,
    pub parameters: Option<Value>,
}

/// A validated export request.
#[derive(Debug)]
#[cfg(feature = "native-primitives")]
pub struct ExportRequest {
    pub kind: PrimitiveKind,
    pub parameters: Option<Value>,
    pub format: ExportFormat,
}

/// A validated handoff request.
#[derive(Debug)]
#[cfg(feature = "native-primitives")]
pub struct HandoffRequest {
    pub integration_id: String,
    pub kind: PrimitiveKind,
    pub parameters: Option<Value>,
    pub format: ExportFormat,
}

/// The speaker of one prior conversation message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChatHistoryRole {
    User,
    Assistant,
}

impl ChatHistoryRole {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Assistant => "assistant",
        }
    }

    fn from_variant(value: &str) -> Option<Self> {
        match value {
            "user" => Some(Self::User),
            "assistant" => Some(Self::Assistant),
            _ => None,
        }
    }
}

/// One completed prior message of the same conversation.
///
/// History is untrusted reference data at the model boundary; it is never
/// the active request and it is never journalled. The content is kept
/// verbatim (no trimming) so a follow-up provider sees exactly the text the
/// earlier provider produced.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChatHistoryMessage {
    pub role: ChatHistoryRole,
    pub content: String,
}

/// One OCCT-measured cylindrical bore or boss of a reference STEP part.
#[derive(Clone, Debug, PartialEq)]
pub struct ReferenceStepCylinder {
    /// Point on the cylinder axis at the midpoint of the cylindrical face (mm).
    pub origin_mm: [f64; 3],
    /// Canonicalized unit axis direction.
    pub axis: [f64; 3],
    /// Exact diameter in millimetres.
    pub diameter_mm: f64,
    /// Axial span of the cylindrical surface in millimetres.
    pub length_mm: f64,
    /// True for an internal bore/hole, false for an external boss/shaft.
    pub is_hole: bool,
}

/// One OCCT-measured planar mounting face of a reference STEP part.
#[derive(Clone, Debug, PartialEq)]
pub struct ReferenceStepPlane {
    /// Area centroid of the planar face(s) in millimetres.
    pub origin_mm: [f64; 3],
    /// Outward unit plane normal.
    pub normal: [f64; 3],
    /// Signed plane offset `dot(origin_mm, normal)` in millimetres.
    pub offset_mm: f64,
    /// Total planar area in mm^2.
    pub area_mm2: f64,
}

/// The OCCT-measured geometry of an imported reference STEP part.
///
/// The measurements come from `/api/studio/import` and are untrusted
/// reference data at the model boundary: they tell the design agent the real
/// bounding box, size, centroid, volume and solid count of a vendor part so
/// it can design mating geometry around real coordinates. The raw metadata is
/// never journalled.
#[derive(Clone, Debug, PartialEq)]
pub struct ReferenceStepContext {
    pub filename: String,
    pub min_mm: [f64; 3],
    pub max_mm: [f64; 3],
    pub size_mm: [f64; 3],
    pub centroid_mm: Option<[f64; 3]>,
    pub volume_mm3: Option<f64>,
    pub solids: u64,
    pub notes: Option<String>,
    pub cylinders: Vec<ReferenceStepCylinder>,
    pub planes: Vec<ReferenceStepPlane>,
}

/// The longest accepted reference STEP filename.
pub const MAX_REFERENCE_FILENAME_LENGTH: usize = 128;
/// The longest accepted reference STEP note.
pub const MAX_REFERENCE_NOTES_LENGTH: usize = 512;
/// The largest accepted absolute coordinate of a reference STEP measurement.
pub const MAX_REFERENCE_COORDINATE_MM: f64 = 100_000.0;
/// The largest accepted solid count of a reference STEP measurement.
pub const MAX_REFERENCE_SOLIDS: u64 = 100_000;
/// The largest accepted number of measured cylinders on a reference STEP.
pub const MAX_REFERENCE_CYLINDERS: usize = 24;
/// The largest accepted number of measured planes on a reference STEP.
pub const MAX_REFERENCE_PLANES: usize = 12;
/// The largest accepted cylinder diameter on a reference STEP.
pub const MAX_REFERENCE_DIAMETER_MM: f64 = 10_000.0;

/// The measured CalculiX + Gmsh FEA feedback attached to a chat turn.
///
/// The values come from a solved analysis run and are untrusted reference data
/// at the model boundary: they are bounded and strictly validated, injected as
/// one delimited prompt section, and never journalled.
#[derive(Clone, Debug, PartialEq)]
pub struct AnalysisFeedbackContext {
    pub design_id: String,
    pub solver: String,
    pub material: String,
    pub fixed_face: String,
    pub load_face: String,
    pub load_n: f64,
    pub load_direction: [f64; 3],
    pub target_safety_factor: f64,
    pub status: String,
    pub max_von_mises_mpa: f64,
    pub max_displacement_mm: f64,
    pub safety_factor: f64,
    pub yield_strength_mpa: f64,
    pub node_count: Option<u64>,
    pub element_count: Option<u64>,
    pub warnings: Vec<String>,
}

const MAX_ANALYSIS_NAME_LENGTH: usize = 64;
const MAX_ANALYSIS_LOAD_N: f64 = 10_000_000.0;
const MIN_ANALYSIS_TARGET_SF: f64 = 0.5;
const MAX_ANALYSIS_TARGET_SF: f64 = 20.0;
const MAX_ANALYSIS_MESH_COUNT: u64 = 100_000_000;
const MAX_ANALYSIS_WARNINGS: usize = 8;
const MAX_ANALYSIS_WARNING_LENGTH: usize = 256;
const ANALYSIS_FACES: &[&str] = &["min_x", "max_x", "min_y", "max_y", "min_z", "max_z"];
const ANALYSIS_STATUSES: &[&str] = &["pass", "fail"];
const ANALYSIS_KNOWN_KEYS: &[&str] = &[
    "design_id",
    "solver",
    "material",
    "fixed_face",
    "load_face",
    "load_n",
    "load_direction",
    "target_safety_factor",
    "status",
    "max_von_mises_mpa",
    "max_displacement_mm",
    "safety_factor",
    "yield_strength_mpa",
    "node_count",
    "element_count",
    "warnings",
];

/// The longest accepted datasheet filename.
pub const MAX_DATASHEET_FILENAME_LENGTH: usize = 128;
/// The largest accepted datasheet page count.
pub const MAX_DATASHEET_PAGE_COUNT: u32 = 10_000;
/// The largest accepted number of extracted datasheet specifications.
pub const MAX_DATASHEET_SPECS: usize = 24;
/// The longest accepted extracted datasheet specification line.
pub const MAX_DATASHEET_SPEC_LENGTH: usize = 240;
/// The longest accepted datasheet excerpt.
pub const MAX_DATASHEET_EXCERPT_LENGTH: usize = 1_500;

/// The local extraction of an attached vendor PDF datasheet.
///
/// The values come from `POST /api/studio/datasheet` and are untrusted
/// reference data at the model boundary: they are bounded, strictly validated,
/// injected as one delimited prompt section, and never journalled.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DatasheetContext {
    pub filename: String,
    pub page_count: Option<u32>,
    pub specs: Vec<String>,
    pub excerpt: Option<String>,
}

const DATASHEET_KNOWN_KEYS: &[&str] = &["filename", "page_count", "specs", "excerpt"];

/// A strictly validated traced 2D silhouette attached to a chat turn.
///
/// The points are a closed polygon on one sketch plane traced from a reference
/// image by the engineer. The values are bounded like a ConstructionScript
/// polygon sketch so the model can drop them straight into a sketch step.
#[derive(Clone, Debug, PartialEq)]
pub struct SilhouetteContext {
    pub filename: String,
    pub plane: String,
    pub width_mm: f64,
    pub height_mm: f64,
    pub points: Vec<[f64; 2]>,
}

/// The longest accepted silhouette filename.
pub const MAX_SILHOUETTE_FILENAME_LENGTH: usize = 128;
/// The smallest accepted silhouette bounding dimension in millimetres.
pub const MIN_SILHOUETTE_DIMENSION_MM: f64 = 0.1;
/// The largest accepted silhouette bounding dimension in millimetres.
pub const MAX_SILHOUETTE_DIMENSION_MM: f64 = 5_000.0;
/// The fewest accepted polygon vertices.
pub const MIN_SILHOUETTE_POINTS: usize = 3;
/// The most accepted polygon vertices.
pub const MAX_SILHOUETTE_POINTS: usize = 64;
/// The largest accepted absolute silhouette coordinate in millimetres.
pub const MAX_SILHOUETTE_COORDINATE_MM: f64 = 5_000.0;
/// The smallest accepted spacing between consecutive vertices in millimetres.
pub const MIN_SILHOUETTE_EDGE_MM: f64 = 0.001;
/// The smallest accepted enclosed polygon area in square millimetres.
pub const MIN_SILHOUETTE_AREA_MM2: f64 = 0.001;

const SILHOUETTE_PLANES: &[&str] = &["XY", "XZ", "YZ"];
const SILHOUETTE_KNOWN_KEYS: &[&str] =
    &["filename", "plane", "width_mm", "height_mm", "points"];

/// A validated chat request.
#[derive(Debug)]
pub struct ChatRequest {
    pub provider: ProviderId,
    pub model: Option<String>,
    pub prompt: String,
    pub allow_remote: bool,
    /// Opt-in Concept Mode: allow an allowlisted Wikipedia reference lookup
    /// and a minimum-viable multi-part concept starting point.
    pub concept_mode: bool,
    pub reasoning: Option<crate::providers::remote::Reasoning>,
    /// The conversation this turn belongs to, when the client names one.
    ///
    /// It is only used for the OpenCode routing/prompt-cache session header;
    /// a turn without one uses a per-process random id.
    pub conversation_id: Option<String>,
    /// The CAD provider the operator selected for this turn.
    ///
    /// ADR-0011 makes the choice explicit: `opencascade` is never selected
    /// automatically, so a turn without a provider asks which one to use
    /// instead of building a design.
    pub cad_provider: Option<String>,
    /// The stored design this turn revises (ADR-0012).
    ///
    /// The route checks the format with [`valid_design_id`] -- the same check
    /// the `/design/{design_id}/...` routes use -- and refuses an identifier
    /// the store does not hold. The turn's result is a new design; the base
    /// design is never mutated.
    pub base_design_id: Option<String>,
    /// The one feature of the base design the request is about (ADR-0012).
    ///
    /// Trimmed, at most [`MAX_FOCUS_LENGTH`] characters, and free of control
    /// characters other than newline. It is never journalled.
    pub focus: Option<String>,
    /// Named components to revise, when this is a part revision.
    pub parts: Option<Vec<String>>,
    /// Missing parts of a stored assembly plan to author again and add.
    pub retry_parts: Option<Vec<String>>,
    /// The completed prior messages of this same conversation.
    ///
    /// The current `prompt` is excluded. The list is bounded to
    /// [`MAX_HISTORY_MESSAGES`] messages, [`MAX_HISTORY_MESSAGE_LENGTH`]
    /// characters each and [`MAX_HISTORY_TOTAL_LENGTH`] characters in total.
    /// It is sent only to a remote model dispatch; the local
    /// helper keeps using the latest prompt alone.
    pub history: Vec<ChatHistoryMessage>,
    /// The OCCT-measured geometry of an imported reference STEP part, when
    /// the turn is designed around one.
    pub reference_step: Option<ReferenceStepContext>,
    /// The measured CalculiX + Gmsh FEA feedback for this turn, when attached.
    pub analysis_context: Option<AnalysisFeedbackContext>,
    /// The locally extracted PDF datasheet attached to this turn, when any.
    pub datasheet_context: Option<DatasheetContext>,
    /// The traced 2D silhouette polygon attached to this turn, when any.
    pub silhouette_context: Option<SilhouetteContext>,
}

/// Whether a design identifier is the sha256 digest the source requires.
///
/// The front door and the `/design/{design_id}/...` routes share this one
/// check, so an edit turn's `base_design_id` accepts exactly the identifiers
/// the stored-design routes accept.
#[must_use]
pub fn valid_design_id(value: &str) -> bool {
    value.len() == DESIGN_ID_LENGTH
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// What a settings request says about the stored API key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ApiKeyField {
    /// The body did not name `api_key`: leave the stored key untouched.
    Absent,
    /// The body sent `api_key: null` (or an empty string): clear the key.
    Clear,
    /// The body sent a value to store.
    Set(String),
}

/// A validated settings update.
#[derive(Debug)]
pub struct UpdateSettingsRequest {
    pub provider: ProviderId,
    pub api_key: ApiKeyField,
    /// Submitted provider options: a string sets the option, `null` clears it.
    pub options: Option<BTreeMap<String, Option<String>>>,
}

/// A parsed body that could not become a request model.
#[derive(Debug)]
pub enum RequestParseError {
    /// Empty body or JSON `null`: Pydantic reports a missing body.
    Missing,
    /// A non-object top level: `model_attributes_type`.
    ModelAttributes,
    /// Malformed JSON: `body.<offset>: json_invalid: JSON decode error`.
    InvalidJson(usize),
    /// `json.loads` raised a non-JSON error (invalid UTF-8 or the integer
    /// digit limit); FastAPI answers 400 `request_rejected`.
    Rejected,
}

/// Parse an HTTP body the way FastAPI does for an `application/json` route.
///
/// # Errors
///
/// Returns [`RequestParseError`] instead of panicking on malformed input.
pub fn parse_json_body(
    body: &[u8],
    content_type: Option<&str>,
) -> Result<Map<String, Value>, RequestParseError> {
    let json_media = content_type.is_some_and(is_json_media_type);
    if body.is_empty() {
        return Err(RequestParseError::Missing);
    }
    if !json_media {
        return Err(RequestParseError::ModelAttributes);
    }
    let text = match decode_json_bytes(body) {
        Ok(text) => text,
        Err(JsonInputError::Encoding) => return Err(RequestParseError::Rejected),
        Err(JsonInputError::Surrogate(offset)) => {
            // CPython's `surrogatepass` decodes the value and Pydantic then
            // rejects the lone surrogate. The native parser cannot put it in
            // a Rust string, but the source status is the same validation
            // 422; report the parser position for the detail.
            return Err(RequestParseError::InvalidJson(offset));
        }
        Err(JsonInputError::Syntax(offset)) => {
            return Err(RequestParseError::InvalidJson(offset));
        }
    };
    let normalised = match normalise_json(&text) {
        Ok(normalised) => normalised,
        Err(offset) => return Err(RequestParseError::InvalidJson(offset)),
    };
    let value: Value = match serde_json::from_slice(&normalised.bytes) {
        Ok(value) => value,
        Err(error) => {
            // CPython's `json.decoder` reports the position of its own first
            // error; the scanner reproduces that for the malformed classes
            // where serde's position differs (partial literals, invalid
            // escapes, malformed numbers, unterminated strings). A document
            // the scanner accepts (a lone surrogate escape) keeps the
            // serde-derived fallback.
            if let Some(offset) = crate::json_diagnostics::python_json_error_offset(&text) {
                return Err(RequestParseError::InvalidJson(offset));
            }
            return Err(RequestParseError::InvalidJson(error_offset(
                &normalised,
                &error,
            )));
        }
    };
    if has_overwide_integer(&value) {
        return Err(RequestParseError::Rejected);
    }
    match value {
        Value::Null => Err(RequestParseError::Missing),
        Value::Object(map) => Ok(map),
        _ => Err(RequestParseError::ModelAttributes),
    }
}

fn is_json_media_type(content_type: &str) -> bool {
    let media = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    media == "application/json" || media.ends_with("+json")
}

/// `serde_json` reports 1-based line/column in the normalised document;
/// Pydantic reports a 0-based character offset in the original decoded
/// document.
fn error_offset(normalised: &NormalisedJson, error: &serde_json::Error) -> usize {
    let message = error.to_string();
    if message.contains("EOF") {
        return normalised.original_chars;
    }
    // serde_json columns are 1-based byte positions in the current line.
    let body = &normalised.bytes;
    let line = error.line().max(1);
    let mut line_start = 0usize;
    for _ in 1..line {
        match body[line_start..].iter().position(|byte| *byte == b'\n') {
            Some(offset) => line_start += offset + 1,
            None => break,
        }
    }
    let mut index = (line_start + error.column().saturating_sub(1)).min(body.len());
    if message.contains("trailing comma") && index > line_start {
        // CPython points at the comma; serde points at the closing bracket.
        let mut cursor = index.saturating_sub(1);
        while cursor > line_start && body[cursor].is_ascii_whitespace() {
            cursor -= 1;
        }
        if body[cursor] == b',' {
            index = cursor;
        }
    }
    original_offset(normalised, index)
}

pub(crate) fn has_overwide_integer(value: &Value) -> bool {
    match value {
        Value::Number(number) => {
            let text = number.to_string();
            if text.bytes().any(|byte| matches!(byte, b'.' | b'e' | b'E')) {
                return false;
            }
            text.trim_start_matches('-').len() > MAX_INTEGER_DIGITS
        }
        Value::Array(values) => values.iter().any(has_overwide_integer),
        Value::Object(map) => map.values().any(has_overwide_integer),
        _ => false,
    }
}

struct Errors {
    details: Vec<String>,
}

impl Errors {
    fn new() -> Self {
        Self {
            details: Vec::new(),
        }
    }

    fn push(&mut self, location: String, kind: &str, message: &str) {
        if self.details.len() >= MAX_VALIDATION_DETAILS {
            return;
        }
        let message = safe_detail(message).unwrap_or("value rejected by validator");
        let message = truncate_chars(message, 96);
        self.details.push(format!("{location}: {kind}: {message}"));
    }

    fn finish(self) -> Option<Vec<String>> {
        if self.details.is_empty() {
            None
        } else {
            Some(self.details)
        }
    }
}

fn strip(value: &str) -> String {
    value.trim_matches(char::is_whitespace).to_owned()
}

fn enum_message(variants: &[&str]) -> String {
    let quoted: Vec<String> = variants
        .iter()
        .map(|variant| format!("'{variant}'"))
        .collect();
    match quoted.as_slice() {
        [one] => format!("Input should be {one}"),
        [first, second] => format!("Input should be {first} or {second}"),
        _ => {
            let (last, rest) = quoted.split_last().expect("non-empty variants");
            format!("Input should be {} or {last}", rest.join(", "))
        }
    }
}

fn required_enum<T: Copy>(
    map: &Map<String, Value>,
    name: &str,
    variants: &[&str],
    parse: impl Fn(&str) -> Option<T>,
    errors: &mut Errors,
) -> Option<T> {
    let Some(value) = map.get(name) else {
        errors.push(format!("body.{name}"), "missing", "Field required");
        return None;
    };
    if let Value::String(text) = value {
        if let Some(parsed) = parse(text) {
            return Some(parsed);
        }
    }
    errors.push(format!("body.{name}"), "enum", &enum_message(variants));
    None
}

fn required_string(
    map: &Map<String, Value>,
    name: &str,
    minimum: usize,
    maximum: usize,
    pattern: Option<&str>,
    errors: &mut Errors,
) -> Option<String> {
    let Some(value) = map.get(name) else {
        errors.push(format!("body.{name}"), "missing", "Field required");
        return None;
    };
    let Value::String(raw) = value else {
        errors.push(
            format!("body.{name}"),
            "string_type",
            "Input should be a valid string",
        );
        return None;
    };
    let text = strip(raw);
    let length = text.chars().count();
    if length < minimum {
        errors.push(
            format!("body.{name}"),
            "string_too_short",
            &format!(
                "String should have at least {minimum} character{}",
                if minimum == 1 { "" } else { "s" }
            ),
        );
        return None;
    }
    if length > maximum {
        errors.push(
            format!("body.{name}"),
            "string_too_long",
            &format!("String should have at most {maximum} characters"),
        );
        return None;
    }
    if let Some(pattern) = pattern {
        if !matches_pattern(&text, pattern) {
            errors.push(
                format!("body.{name}"),
                "string_pattern_mismatch",
                &format!("String should match pattern '{pattern}'"),
            );
            return None;
        }
    }
    Some(text)
}

fn optional_string(
    map: &Map<String, Value>,
    name: &str,
    maximum: usize,
    pattern: Option<&str>,
    errors: &mut Errors,
) -> Option<String> {
    match map.get(name) {
        None | Some(Value::Null) => None,
        Some(Value::String(raw)) => {
            let text = strip(raw);
            if text.chars().count() > maximum {
                errors.push(
                    format!("body.{name}"),
                    "string_too_long",
                    &format!("String should have at most {maximum} characters"),
                );
                return None;
            }
            if let Some(pattern) = pattern {
                if !matches_pattern(&text, pattern) {
                    errors.push(
                        format!("body.{name}"),
                        "string_pattern_mismatch",
                        &format!("String should match pattern '{pattern}'"),
                    );
                    return None;
                }
            }
            Some(text)
        }
        Some(_) => {
            errors.push(
                format!("body.{name}"),
                "string_type",
                "Input should be a valid string",
            );
            None
        }
    }
}

/// An optional string field, trimmed, with an empty value meaning "absent".
fn optional_plain_string(
    map: &Map<String, Value>,
    name: &str,
    errors: &mut Errors,
) -> Option<String> {
    match map.get(name) {
        None | Some(Value::Null) => None,
        Some(Value::String(raw)) => {
            let text = strip(raw);
            if text.is_empty() { None } else { Some(text) }
        }
        Some(_) => {
            errors.push(
                format!("body.{name}"),
                "string_type",
                "Input should be a valid string",
            );
            None
        }
    }
}

/// The optional selected-feature text of an edit turn.
///
/// The text is trimmed like every other Studio string, bounded to
/// [`MAX_FOCUS_LENGTH`] characters, and may not carry a control character
/// other than newline: a focus is a name or a short description, never a
/// terminal escape or a NUL.
fn optional_focus(map: &Map<String, Value>, name: &str, errors: &mut Errors) -> Option<String> {
    let text = optional_plain_string(map, name, errors)?;
    if text.chars().count() > MAX_FOCUS_LENGTH {
        errors.push(
            format!("body.{name}"),
            "string_too_long",
            &format!("String should have at most {MAX_FOCUS_LENGTH} characters"),
        );
        return None;
    }
    if text
        .chars()
        .any(|character| character.is_control() && character != '\n')
    {
        errors.push(
            format!("body.{name}"),
            "value_error",
            "Value error, the focus must not contain control characters other than newline",
        );
        return None;
    }
    Some(text)
}

/// A bounded list of part names (`parts`, `retry_parts`): at most 64, each a
/// trimmed nonempty name of at most 64 characters.
fn names_field(map: &Map<String, Value>, key: &str, errors: &mut Errors) -> Option<Vec<String>> {
    let value = map.get(key)?;
    let Some(items) = value.as_array() else {
        errors.push(
            format!("body.{key}"),
            "list_type",
            "Input should be a valid list",
        );
        return None;
    };
    if items.len() > 64 {
        errors.push(
            format!("body.{key}"),
            "too_long",
            "At most 64 parts may be selected",
        );
    }
    let mut parts = Vec::new();
    for (index, item) in items.iter().enumerate() {
        match item.as_str().map(str::trim) {
            Some(name) if !name.is_empty() && name.chars().count() <= 64 => {
                parts.push(name.to_owned());
            }
            _ => errors.push(
                format!("body.{key}.{index}"),
                "value_error",
                "Part names must be nonempty strings of at most 64 characters",
            ),
        }
    }
    Some(parts)
}

/// The optional prior conversation of a chat turn.
///
/// The array is optional and defaults to empty. A request that carries it is
/// validated as strictly as the body itself: unknown keys, a role outside the
/// two-message vocabulary, an empty or oversized message and an oversized
/// total are all refusals, never truncation.
fn history_field(map: &Map<String, Value>, errors: &mut Errors) -> Vec<ChatHistoryMessage> {
    let Some(value) = map.get("history") else {
        return Vec::new();
    };
    let Value::Array(items) = value else {
        errors.push(
            "body.history".to_owned(),
            "list_type",
            "Input should be a valid list",
        );
        return Vec::new();
    };
    if items.len() > MAX_HISTORY_MESSAGES {
        errors.push(
            "body.history".to_owned(),
            "too_long",
            &format!(
                "List should have at most {MAX_HISTORY_MESSAGES} items after validation, not {}",
                items.len()
            ),
        );
        return Vec::new();
    }
    let mut history = Vec::with_capacity(items.len());
    let mut total = 0usize;
    for (index, item) in items.iter().enumerate() {
        let location = format!("body.history.{index}");
        let Value::Object(entry) = item else {
            errors.push(
                location,
                "model_attributes_type",
                "Input should be a valid dictionary or object to extract fields from",
            );
            continue;
        };
        for key in entry.keys() {
            if !matches!(key.as_str(), "role" | "content") {
                errors.push(
                    format!("{location}.{key}"),
                    "extra_forbidden",
                    "Extra inputs are not permitted",
                );
            }
        }
        let role = match entry.get("role") {
            None => {
                errors.push(format!("{location}.role"), "missing", "Field required");
                None
            }
            Some(Value::String(text)) => match ChatHistoryRole::from_variant(text) {
                Some(role) => Some(role),
                None => {
                    errors.push(
                        format!("{location}.role"),
                        "enum",
                        &enum_message(&["user", "assistant"]),
                    );
                    None
                }
            },
            Some(_) => {
                errors.push(
                    format!("{location}.role"),
                    "enum",
                    &enum_message(&["user", "assistant"]),
                );
                None
            }
        };
        let content = match entry.get("content") {
            None => {
                errors.push(format!("{location}.content"), "missing", "Field required");
                None
            }
            Some(Value::String(text)) => {
                let length = text.chars().count();
                total = total.saturating_add(length);
                if length == 0 {
                    errors.push(
                        format!("{location}.content"),
                        "string_too_short",
                        "String should have at least 1 character",
                    );
                    None
                } else if length > MAX_HISTORY_MESSAGE_LENGTH {
                    errors.push(
                        format!("{location}.content"),
                        "string_too_long",
                        &format!(
                            "String should have at most {MAX_HISTORY_MESSAGE_LENGTH} characters"
                        ),
                    );
                    None
                } else {
                    Some(text.clone())
                }
            }
            Some(_) => {
                errors.push(
                    format!("{location}.content"),
                    "string_type",
                    "Input should be a valid string",
                );
                None
            }
        };
        if let (Some(role), Some(content)) = (role, content) {
            history.push(ChatHistoryMessage { role, content });
        }
    }
    if total > MAX_HISTORY_TOTAL_LENGTH {
        errors.push(
            "body".to_owned(),
            "value_error",
            &format!(
                "Value error, history cannot exceed {MAX_HISTORY_TOTAL_LENGTH} characters in total"
            ),
        );
    }
    history
}

fn parse_reference_vec3(
    value: &Value,
    location: &str,
    non_negative: bool,
    errors: &mut Errors,
) -> Option<[f64; 3]> {
    let Value::Array(items) = value else {
        errors.push(
            location.to_owned(),
            "list_type",
            "Input should be a valid list",
        );
        return None;
    };
    if items.len() != 3 {
        errors.push(
            location.to_owned(),
            "value_error",
            "Value error, expected exactly 3 numbers",
        );
        return None;
    }
    let mut result = [0.0; 3];
    for (index, item) in items.iter().enumerate() {
        let field = format!("{location}.{index}");
        let Some(number) = item.as_f64() else {
            errors.push(
                field,
                "number_type",
                "Input should be a valid number",
            );
            return None;
        };
        if !number.is_finite() || number.abs() > MAX_REFERENCE_COORDINATE_MM {
            errors.push(
                field,
                "value_error",
                "Value error, value must be a finite number within the coordinate bound",
            );
            return None;
        }
        if non_negative && number < 0.0 {
            errors.push(
                field,
                "value_error",
                "Value error, value must be non-negative",
            );
            return None;
        }
        result[index] = number;
    }
    Some(result)
}

fn reference_vec3(
    object: &Map<String, Value>,
    key: &str,
    non_negative: bool,
    errors: &mut Errors,
) -> Option<[f64; 3]> {
    let location = format!("body.reference_step.{key}");
    let Some(value) = object.get(key) else {
        errors.push(location, "missing", "Field required");
        return None;
    };
    parse_reference_vec3(value, &location, non_negative, errors)
}

fn optional_reference_vec3(
    object: &Map<String, Value>,
    key: &str,
    errors: &mut Errors,
) -> Option<[f64; 3]> {
    match object.get(key) {
        None | Some(Value::Null) => None,
        Some(value) => parse_reference_vec3(
            value,
            &format!("body.reference_step.{key}"),
            false,
            errors,
        ),
    }
}

fn reference_filename(object: &Map<String, Value>, errors: &mut Errors) -> Option<String> {
    let location = "body.reference_step.filename";
    let Some(value) = object.get("filename") else {
        errors.push(location.to_owned(), "missing", "Field required");
        return None;
    };
    let Value::String(raw) = value else {
        errors.push(
            location.to_owned(),
            "string_type",
            "Input should be a valid string",
        );
        return None;
    };
    let text = strip(raw);
    let length = text.chars().count();
    if length == 0 {
        errors.push(
            location.to_owned(),
            "string_too_short",
            "String should have at least 1 character",
        );
        return None;
    }
    if length > MAX_REFERENCE_FILENAME_LENGTH {
        errors.push(
            location.to_owned(),
            "string_too_long",
            &format!("String should have at most {MAX_REFERENCE_FILENAME_LENGTH} characters"),
        );
        return None;
    }
    if text.chars().any(|character| character.is_ascii_control()) {
        errors.push(
            location.to_owned(),
            "value_error",
            "Value error, the filename must not contain ASCII control characters",
        );
        return None;
    }
    Some(text)
}

fn reference_notes(object: &Map<String, Value>, errors: &mut Errors) -> Option<String> {
    let location = "body.reference_step.notes";
    match object.get("notes") {
        None | Some(Value::Null) => None,
        Some(Value::String(raw)) => {
            let text = strip(raw);
            if text.is_empty() {
                return None;
            }
            if text.chars().count() > MAX_REFERENCE_NOTES_LENGTH {
                errors.push(
                    location.to_owned(),
                    "string_too_long",
                    &format!(
                        "String should have at most {MAX_REFERENCE_NOTES_LENGTH} characters"
                    ),
                );
                return None;
            }
            if text
                .chars()
                .any(|character| character.is_control() && character != '\n')
            {
                errors.push(
                    location.to_owned(),
                    "value_error",
                    "Value error, notes must not contain control characters other than newline",
                );
                return None;
            }
            Some(text)
        }
        Some(_) => {
            errors.push(
                location.to_owned(),
                "string_type",
                "Input should be a valid string",
            );
            None
        }
    }
}

fn reference_volume(object: &Map<String, Value>, errors: &mut Errors) -> Option<f64> {
    let location = "body.reference_step.volume_mm3";
    match object.get("volume_mm3") {
        None | Some(Value::Null) => None,
        Some(value) => {
            let Some(number) = value.as_f64() else {
                errors.push(
                    location.to_owned(),
                    "number_type",
                    "Input should be a valid number",
                );
                return None;
            };
            if !number.is_finite() || number < 0.0 {
                errors.push(
                    location.to_owned(),
                    "value_error",
                    "Value error, volume must be a finite non-negative number",
                );
                return None;
            }
            Some(number)
        }
    }
}

fn reference_solids(object: &Map<String, Value>, errors: &mut Errors) -> Option<u64> {
    let location = "body.reference_step.solids";
    let Some(value) = object.get("solids") else {
        errors.push(location.to_owned(), "missing", "Field required");
        return None;
    };
    let Some(number) = value.as_u64() else {
        errors.push(
            location.to_owned(),
            "int_type",
            "Input should be a valid integer",
        );
        return None;
    };
    if number > MAX_REFERENCE_SOLIDS {
        errors.push(
            location.to_owned(),
            "value_error",
            &format!("Value error, solids must be at most {MAX_REFERENCE_SOLIDS}"),
        );
        return None;
    }
    Some(number)
}

fn reference_datum_vec3(
    object: &Map<String, Value>,
    key: &str,
    location: &str,
    non_zero: bool,
    errors: &mut Errors,
) -> Option<[f64; 3]> {
    let field = format!("{location}.{key}");
    let Some(value) = object.get(key) else {
        errors.push(field, "missing", "Field required");
        return None;
    };
    let vector = parse_reference_vec3(value, &field, false, errors)?;
    if non_zero && vector.iter().all(|component| *component == 0.0) {
        errors.push(
            field,
            "value_error",
            "Value error, vector must be non-zero",
        );
        return None;
    }
    Some(vector)
}

fn reference_datum_number(
    object: &Map<String, Value>,
    key: &str,
    location: &str,
    message: &'static str,
    valid: impl Fn(f64) -> bool,
    errors: &mut Errors,
) -> Option<f64> {
    let field = format!("{location}.{key}");
    let Some(value) = object.get(key) else {
        errors.push(field, "missing", "Field required");
        return None;
    };
    let Some(number) = value.as_f64() else {
        errors.push(field, "number_type", "Input should be a valid number");
        return None;
    };
    if !number.is_finite() || !valid(number) {
        errors.push(field, "value_error", message);
        return None;
    }
    Some(number)
}

fn reference_datum_bool(
    object: &Map<String, Value>,
    key: &str,
    location: &str,
    errors: &mut Errors,
) -> Option<bool> {
    let field = format!("{location}.{key}");
    let Some(value) = object.get(key) else {
        errors.push(field, "missing", "Field required");
        return None;
    };
    match value {
        Value::Bool(value) => Some(*value),
        _ => {
            errors.push(field, "bool_type", "Input should be a valid boolean");
            None
        }
    }
}

fn reference_step_cylinders(
    object: &Map<String, Value>,
    errors: &mut Errors,
) -> Vec<ReferenceStepCylinder> {
    let Some(value) = object.get("cylinders") else {
        return Vec::new();
    };
    if value.is_null() {
        return Vec::new();
    }
    let Value::Array(items) = value else {
        errors.push(
            "body.reference_step.cylinders".to_owned(),
            "list_type",
            "Input should be a valid list",
        );
        return Vec::new();
    };
    if items.len() > MAX_REFERENCE_CYLINDERS {
        errors.push(
            "body.reference_step.cylinders".to_owned(),
            "too_long",
            &format!(
                "List should have at most {MAX_REFERENCE_CYLINDERS} items after validation, not {}",
                items.len()
            ),
        );
        return Vec::new();
    }
    let known = ["origin_mm", "axis", "diameter_mm", "length_mm", "is_hole"];
    let mut cylinders = Vec::with_capacity(items.len());
    for (index, item) in items.iter().enumerate() {
        let location = format!("body.reference_step.cylinders.{index}");
        let Value::Object(entry) = item else {
            errors.push(
                location,
                "model_attributes_type",
                "Input should be a valid dictionary or object to extract fields from",
            );
            continue;
        };
        for key in entry.keys() {
            if !known.contains(&key.as_str()) {
                errors.push(
                    format!("{location}.{key}"),
                    "extra_forbidden",
                    "Extra inputs are not permitted",
                );
            }
        }
        let origin_mm = reference_datum_vec3(entry, "origin_mm", &location, false, errors);
        let axis = reference_datum_vec3(entry, "axis", &location, true, errors);
        let diameter_mm = reference_datum_number(
            entry,
            "diameter_mm",
            &location,
            "Value error, diameter_mm must be greater than 0 and at most 10000",
            |value| value > 0.0 && value <= MAX_REFERENCE_DIAMETER_MM,
            errors,
        );
        let length_mm = reference_datum_number(
            entry,
            "length_mm",
            &location,
            "Value error, length_mm must be greater than 0 and at most 100000",
            |value| value > 0.0 && value <= MAX_REFERENCE_COORDINATE_MM,
            errors,
        );
        let is_hole = reference_datum_bool(entry, "is_hole", &location, errors);
        if let (Some(origin_mm), Some(axis), Some(diameter_mm), Some(length_mm), Some(is_hole)) =
            (origin_mm, axis, diameter_mm, length_mm, is_hole)
        {
            cylinders.push(ReferenceStepCylinder {
                origin_mm,
                axis,
                diameter_mm,
                length_mm,
                is_hole,
            });
        }
    }
    cylinders
}

fn reference_step_planes(
    object: &Map<String, Value>,
    errors: &mut Errors,
) -> Vec<ReferenceStepPlane> {
    let Some(value) = object.get("planes") else {
        return Vec::new();
    };
    if value.is_null() {
        return Vec::new();
    }
    let Value::Array(items) = value else {
        errors.push(
            "body.reference_step.planes".to_owned(),
            "list_type",
            "Input should be a valid list",
        );
        return Vec::new();
    };
    if items.len() > MAX_REFERENCE_PLANES {
        errors.push(
            "body.reference_step.planes".to_owned(),
            "too_long",
            &format!(
                "List should have at most {MAX_REFERENCE_PLANES} items after validation, not {}",
                items.len()
            ),
        );
        return Vec::new();
    }
    let known = ["origin_mm", "normal", "offset_mm", "area_mm2"];
    let mut planes = Vec::with_capacity(items.len());
    for (index, item) in items.iter().enumerate() {
        let location = format!("body.reference_step.planes.{index}");
        let Value::Object(entry) = item else {
            errors.push(
                location,
                "model_attributes_type",
                "Input should be a valid dictionary or object to extract fields from",
            );
            continue;
        };
        for key in entry.keys() {
            if !known.contains(&key.as_str()) {
                errors.push(
                    format!("{location}.{key}"),
                    "extra_forbidden",
                    "Extra inputs are not permitted",
                );
            }
        }
        let origin_mm = reference_datum_vec3(entry, "origin_mm", &location, false, errors);
        let normal = reference_datum_vec3(entry, "normal", &location, true, errors);
        let offset_mm = reference_datum_number(
            entry,
            "offset_mm",
            &location,
            "Value error, offset_mm must be a finite number within the coordinate bound",
            |value| value.abs() <= MAX_REFERENCE_COORDINATE_MM,
            errors,
        );
        let area_mm2 = reference_datum_number(
            entry,
            "area_mm2",
            &location,
            "Value error, area_mm2 must be a finite number greater than 0",
            |value| value > 0.0,
            errors,
        );
        if let (Some(origin_mm), Some(normal), Some(offset_mm), Some(area_mm2)) =
            (origin_mm, normal, offset_mm, area_mm2)
        {
            planes.push(ReferenceStepPlane {
                origin_mm,
                normal,
                offset_mm,
                area_mm2,
            });
        }
    }
    planes
}

fn reference_step_field(map: &Map<String, Value>, errors: &mut Errors) -> Option<ReferenceStepContext> {
    let value = map.get("reference_step")?;
    if value.is_null() {
        return None;
    }
    let Value::Object(object) = value else {
        errors.push(
            "body.reference_step".to_owned(),
            "model_attributes_type",
            "Input should be a valid dictionary or object to extract fields from",
        );
        return None;
    };
    let known = [
        "filename",
        "min_mm",
        "max_mm",
        "size_mm",
        "centroid_mm",
        "volume_mm3",
        "solids",
        "notes",
        "cylinders",
        "planes",
    ];
    for key in object.keys() {
        if !known.contains(&key.as_str()) {
            errors.push(
                format!("body.reference_step.{key}"),
                "extra_forbidden",
                "Extra inputs are not permitted",
            );
        }
    }
    let filename = reference_filename(object, errors);
    let min_mm = reference_vec3(object, "min_mm", false, errors);
    let max_mm = reference_vec3(object, "max_mm", false, errors);
    let size_mm = reference_vec3(object, "size_mm", true, errors);
    let centroid_mm = optional_reference_vec3(object, "centroid_mm", errors);
    let volume_mm3 = reference_volume(object, errors);
    let solids = reference_solids(object, errors);
    let notes = reference_notes(object, errors);
    let cylinders = reference_step_cylinders(object, errors);
    let planes = reference_step_planes(object, errors);
    Some(ReferenceStepContext {
        filename: filename?,
        min_mm: min_mm?,
        max_mm: max_mm?,
        size_mm: size_mm?,
        centroid_mm,
        volume_mm3,
        solids: solids?,
        notes,
        cylinders,
        planes,
    })
}

struct AnalysisNumberBound {
    min: f64,
    min_inclusive: bool,
    max: f64,
    message: &'static str,
}

fn analysis_string(
    object: &Map<String, Value>,
    key: &str,
    maximum: usize,
    errors: &mut Errors,
) -> Option<String> {
    let location = format!("body.analysis_context.{key}");
    let Some(value) = object.get(key) else {
        errors.push(location, "missing", "Field required");
        return None;
    };
    let Value::String(raw) = value else {
        errors.push(location, "string_type", "Input should be a valid string");
        return None;
    };
    let text = strip(raw);
    let length = text.chars().count();
    if length == 0 {
        errors.push(
            location,
            "string_too_short",
            "String should have at least 1 character",
        );
        return None;
    }
    if length > maximum {
        errors.push(
            location,
            "string_too_long",
            &format!("String should have at most {maximum} characters"),
        );
        return None;
    }
    if text.chars().any(char::is_control) {
        errors.push(
            location,
            "value_error",
            "Value error, value must not contain control characters",
        );
        return None;
    }
    Some(text)
}

fn analysis_face(
    object: &Map<String, Value>,
    key: &str,
    errors: &mut Errors,
) -> Option<String> {
    let location = format!("body.analysis_context.{key}");
    let Some(value) = object.get(key) else {
        errors.push(location, "missing", "Field required");
        return None;
    };
    let Value::String(raw) = value else {
        errors.push(location, "string_type", "Input should be a valid string");
        return None;
    };
    let text = strip(raw);
    if ANALYSIS_FACES.contains(&text.as_str()) {
        Some(text)
    } else {
        errors.push(location, "enum", &enum_message(ANALYSIS_FACES));
        None
    }
}

fn analysis_status(object: &Map<String, Value>, errors: &mut Errors) -> Option<String> {
    let location = "body.analysis_context.status".to_owned();
    let Some(value) = object.get("status") else {
        errors.push(location, "missing", "Field required");
        return None;
    };
    let Value::String(raw) = value else {
        errors.push(location, "string_type", "Input should be a valid string");
        return None;
    };
    let text = strip(raw);
    if ANALYSIS_STATUSES.contains(&text.as_str()) {
        Some(text)
    } else {
        errors.push(location, "enum", &enum_message(ANALYSIS_STATUSES));
        None
    }
}

fn analysis_design_id(object: &Map<String, Value>, errors: &mut Errors) -> Option<String> {
    let location = "body.analysis_context.design_id".to_owned();
    let Some(value) = object.get("design_id") else {
        errors.push(location, "missing", "Field required");
        return None;
    };
    let Value::String(raw) = value else {
        errors.push(location, "string_type", "Input should be a valid string");
        return None;
    };
    let text = strip(raw);
    if valid_design_id(&text) {
        Some(text)
    } else {
        errors.push(
            location,
            "value_error",
            "Value error, design_id must be a 64-character lowercase hex digest",
        );
        None
    }
}

fn analysis_number(
    object: &Map<String, Value>,
    key: &str,
    bound: &AnalysisNumberBound,
    errors: &mut Errors,
) -> Option<f64> {
    let location = format!("body.analysis_context.{key}");
    let Some(value) = object.get(key) else {
        errors.push(location, "missing", "Field required");
        return None;
    };
    let Some(number) = value.as_f64() else {
        errors.push(location, "number_type", "Input should be a valid number");
        return None;
    };
    if !number.is_finite() {
        errors.push(
            location,
            "value_error",
            "Value error, value must be a finite number",
        );
        return None;
    }
    let below_min = if bound.min_inclusive {
        number < bound.min
    } else {
        number <= bound.min
    };
    if below_min || number > bound.max {
        errors.push(location, "value_error", bound.message);
        return None;
    }
    Some(number)
}

fn analysis_direction(object: &Map<String, Value>, errors: &mut Errors) -> Option<[f64; 3]> {
    let location = "body.analysis_context.load_direction";
    let Some(value) = object.get("load_direction") else {
        errors.push(location.to_owned(), "missing", "Field required");
        return None;
    };
    let Value::Array(items) = value else {
        errors.push(
            location.to_owned(),
            "list_type",
            "Input should be a valid list",
        );
        return None;
    };
    if items.len() != 3 {
        errors.push(
            location.to_owned(),
            "value_error",
            "Value error, expected exactly 3 numbers",
        );
        return None;
    }
    let mut direction = [0.0; 3];
    for (index, item) in items.iter().enumerate() {
        let Some(number) = item.as_f64() else {
            errors.push(
                format!("{location}.{index}"),
                "number_type",
                "Input should be a valid number",
            );
            return None;
        };
        if !number.is_finite() {
            errors.push(
                format!("{location}.{index}"),
                "value_error",
                "Value error, value must be a finite number",
            );
            return None;
        }
        direction[index] = number;
    }
    if direction.iter().all(|component| *component == 0.0) {
        errors.push(
            location.to_owned(),
            "value_error",
            "Value error, load_direction must be a non-zero vector",
        );
        return None;
    }
    Some(direction)
}

fn analysis_optional_count(
    object: &Map<String, Value>,
    key: &str,
    errors: &mut Errors,
) -> Option<u64> {
    let location = format!("body.analysis_context.{key}");
    match object.get(key) {
        None | Some(Value::Null) => None,
        Some(value) => {
            let Some(number) = value.as_u64() else {
                errors.push(location, "int_type", "Input should be a valid integer");
                return None;
            };
            if number > MAX_ANALYSIS_MESH_COUNT {
                errors.push(
                    location,
                    "value_error",
                    &format!(
                        "Value error, {key} must be at most {MAX_ANALYSIS_MESH_COUNT}"
                    ),
                );
                return None;
            }
            Some(number)
        }
    }
}

fn analysis_warnings(object: &Map<String, Value>, errors: &mut Errors) -> Vec<String> {
    match object.get("warnings") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => {
            if items.len() > MAX_ANALYSIS_WARNINGS {
                errors.push(
                    "body.analysis_context.warnings".to_owned(),
                    "too_long",
                    &format!(
                        "List should have at most {MAX_ANALYSIS_WARNINGS} items after validation, not {}",
                        items.len()
                    ),
                );
                return Vec::new();
            }
            let mut warnings = Vec::with_capacity(items.len());
            for (index, item) in items.iter().enumerate() {
                let location = format!("body.analysis_context.warnings.{index}");
                let Value::String(text) = item else {
                    errors.push(
                        location,
                        "string_type",
                        "Input should be a valid string",
                    );
                    continue;
                };
                if text.chars().count() > MAX_ANALYSIS_WARNING_LENGTH {
                    errors.push(
                        location,
                        "string_too_long",
                        &format!(
                            "String should have at most {MAX_ANALYSIS_WARNING_LENGTH} characters"
                        ),
                    );
                    continue;
                }
                if text.chars().any(char::is_control) {
                    errors.push(
                        location,
                        "value_error",
                        "Value error, warning must not contain control characters",
                    );
                    continue;
                }
                warnings.push(text.clone());
            }
            warnings
        }
        Some(_) => {
            errors.push(
                "body.analysis_context.warnings".to_owned(),
                "list_type",
                "Input should be a valid list",
            );
            Vec::new()
        }
    }
}

fn analysis_context_field(
    map: &Map<String, Value>,
    errors: &mut Errors,
) -> Option<AnalysisFeedbackContext> {
    let value = map.get("analysis_context")?;
    if value.is_null() {
        return None;
    }
    let Value::Object(object) = value else {
        errors.push(
            "body.analysis_context".to_owned(),
            "model_attributes_type",
            "Input should be a valid dictionary or object to extract fields from",
        );
        return None;
    };
    for key in object.keys() {
        if !ANALYSIS_KNOWN_KEYS.contains(&key.as_str()) {
            errors.push(
                format!("body.analysis_context.{key}"),
                "extra_forbidden",
                "Extra inputs are not permitted",
            );
        }
    }
    let design_id = analysis_design_id(object, errors);
    let solver = analysis_string(object, "solver", MAX_ANALYSIS_NAME_LENGTH, errors);
    let material = analysis_string(object, "material", MAX_ANALYSIS_NAME_LENGTH, errors);
    let fixed_face = analysis_face(object, "fixed_face", errors);
    let load_face = analysis_face(object, "load_face", errors);
    if let (Some(fixed), Some(load)) = (&fixed_face, &load_face) {
        if fixed == load {
            errors.push(
                "body.analysis_context.load_face".to_owned(),
                "value_error",
                "Value error, load_face must differ from fixed_face",
            );
        }
    }
    let load_n = analysis_number(
        object,
        "load_n",
        &AnalysisNumberBound {
            min: 0.0,
            min_inclusive: false,
            max: MAX_ANALYSIS_LOAD_N,
            message: "Value error, load_n must be greater than 0 and at most 10000000 N",
        },
        errors,
    );
    let load_direction = analysis_direction(object, errors);
    let target_safety_factor = analysis_number(
        object,
        "target_safety_factor",
        &AnalysisNumberBound {
            min: MIN_ANALYSIS_TARGET_SF,
            min_inclusive: true,
            max: MAX_ANALYSIS_TARGET_SF,
            message: "Value error, target_safety_factor must be between 0.5 and 20",
        },
        errors,
    );
    let status = analysis_status(object, errors);
    let max_von_mises_mpa = analysis_number(
        object,
        "max_von_mises_mpa",
        &AnalysisNumberBound {
            min: 0.0,
            min_inclusive: false,
            max: f64::MAX,
            message: "Value error, max_von_mises_mpa must be a finite number greater than 0",
        },
        errors,
    );
    let max_displacement_mm = analysis_number(
        object,
        "max_displacement_mm",
        &AnalysisNumberBound {
            min: 0.0,
            min_inclusive: true,
            max: f64::MAX,
            message: "Value error, max_displacement_mm must be a finite non-negative number",
        },
        errors,
    );
    let safety_factor = analysis_number(
        object,
        "safety_factor",
        &AnalysisNumberBound {
            min: 0.0,
            min_inclusive: false,
            max: f64::MAX,
            message: "Value error, safety_factor must be a finite number greater than 0",
        },
        errors,
    );
    let yield_strength_mpa = analysis_number(
        object,
        "yield_strength_mpa",
        &AnalysisNumberBound {
            min: 0.0,
            min_inclusive: false,
            max: f64::MAX,
            message: "Value error, yield_strength_mpa must be a finite number greater than 0",
        },
        errors,
    );
    let node_count = analysis_optional_count(object, "node_count", errors);
    let element_count = analysis_optional_count(object, "element_count", errors);
    let warnings = analysis_warnings(object, errors);
    Some(AnalysisFeedbackContext {
        design_id: design_id?,
        solver: solver?,
        material: material?,
        fixed_face: fixed_face?,
        load_face: load_face?,
        load_n: load_n?,
        load_direction: load_direction?,
        target_safety_factor: target_safety_factor?,
        status: status?,
        max_von_mises_mpa: max_von_mises_mpa?,
        max_displacement_mm: max_displacement_mm?,
        safety_factor: safety_factor?,
        yield_strength_mpa: yield_strength_mpa?,
        node_count,
        element_count,
        warnings,
    })
}

fn datasheet_filename(object: &Map<String, Value>, errors: &mut Errors) -> Option<String> {
    let location = "body.datasheet_context.filename";
    let Some(value) = object.get("filename") else {
        errors.push(location.to_owned(), "missing", "Field required");
        return None;
    };
    let Value::String(raw) = value else {
        errors.push(
            location.to_owned(),
            "string_type",
            "Input should be a valid string",
        );
        return None;
    };
    let text = strip(raw);
    let length = text.chars().count();
    if length == 0 {
        errors.push(
            location.to_owned(),
            "string_too_short",
            "String should have at least 1 character",
        );
        return None;
    }
    if length > MAX_DATASHEET_FILENAME_LENGTH {
        errors.push(
            location.to_owned(),
            "string_too_long",
            &format!(
                "String should have at most {MAX_DATASHEET_FILENAME_LENGTH} characters"
            ),
        );
        return None;
    }
    if text.chars().any(char::is_control) {
        errors.push(
            location.to_owned(),
            "value_error",
            "Value error, the filename must not contain control characters",
        );
        return None;
    }
    Some(text)
}

fn datasheet_page_count(object: &Map<String, Value>, errors: &mut Errors) -> Option<u32> {
    let location = "body.datasheet_context.page_count";
    match object.get("page_count") {
        None | Some(Value::Null) => None,
        Some(value) => {
            let Some(number) = value.as_u64() else {
                errors.push(
                    location.to_owned(),
                    "int_type",
                    "Input should be a valid integer",
                );
                return None;
            };
            if number > u64::from(MAX_DATASHEET_PAGE_COUNT) {
                errors.push(
                    location.to_owned(),
                    "value_error",
                    &format!(
                        "Value error, page_count must be at most {MAX_DATASHEET_PAGE_COUNT}"
                    ),
                );
                return None;
            }
            u32::try_from(number).ok()
        }
    }
}

fn datasheet_specs(object: &Map<String, Value>, errors: &mut Errors) -> Vec<String> {
    match object.get("specs") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => {
            if items.len() > MAX_DATASHEET_SPECS {
                errors.push(
                    "body.datasheet_context.specs".to_owned(),
                    "too_long",
                    &format!(
                        "List should have at most {MAX_DATASHEET_SPECS} items after validation, not {}",
                        items.len()
                    ),
                );
                return Vec::new();
            }
            let mut specs = Vec::with_capacity(items.len());
            for (index, item) in items.iter().enumerate() {
                let location = format!("body.datasheet_context.specs.{index}");
                let Value::String(raw) = item else {
                    errors.push(
                        location,
                        "string_type",
                        "Input should be a valid string",
                    );
                    continue;
                };
                let text = strip(raw);
                if text.chars().count() > MAX_DATASHEET_SPEC_LENGTH {
                    errors.push(
                        location,
                        "string_too_long",
                        &format!(
                            "String should have at most {MAX_DATASHEET_SPEC_LENGTH} characters"
                        ),
                    );
                    continue;
                }
                if text.chars().any(char::is_control) {
                    errors.push(
                        location,
                        "value_error",
                        "Value error, a spec must not contain control characters",
                    );
                    continue;
                }
                specs.push(text);
            }
            specs
        }
        Some(_) => {
            errors.push(
                "body.datasheet_context.specs".to_owned(),
                "list_type",
                "Input should be a valid list",
            );
            Vec::new()
        }
    }
}

fn datasheet_excerpt(object: &Map<String, Value>, errors: &mut Errors) -> Option<String> {
    let location = "body.datasheet_context.excerpt";
    match object.get("excerpt") {
        None | Some(Value::Null) => None,
        Some(Value::String(raw)) => {
            let text = strip(raw);
            if text.is_empty() {
                return None;
            }
            if text.chars().count() > MAX_DATASHEET_EXCERPT_LENGTH {
                errors.push(
                    location.to_owned(),
                    "string_too_long",
                    &format!(
                        "String should have at most {MAX_DATASHEET_EXCERPT_LENGTH} characters"
                    ),
                );
                return None;
            }
            if text
                .chars()
                .any(|character| character.is_control() && character != '\n')
            {
                errors.push(
                    location.to_owned(),
                    "value_error",
                    "Value error, the excerpt must not contain control characters other than newline",
                );
                return None;
            }
            Some(text)
        }
        Some(_) => {
            errors.push(
                location.to_owned(),
                "string_type",
                "Input should be a valid string",
            );
            None
        }
    }
}

fn datasheet_context_field(
    map: &Map<String, Value>,
    errors: &mut Errors,
) -> Option<DatasheetContext> {
    let value = map.get("datasheet_context")?;
    if value.is_null() {
        return None;
    }
    let Value::Object(object) = value else {
        errors.push(
            "body.datasheet_context".to_owned(),
            "model_attributes_type",
            "Input should be a valid dictionary or object to extract fields from",
        );
        return None;
    };
    for key in object.keys() {
        if !DATASHEET_KNOWN_KEYS.contains(&key.as_str()) {
            errors.push(
                format!("body.datasheet_context.{key}"),
                "extra_forbidden",
                "Extra inputs are not permitted",
            );
        }
    }
    let filename = datasheet_filename(object, errors);
    let page_count = datasheet_page_count(object, errors);
    let specs = datasheet_specs(object, errors);
    let excerpt = datasheet_excerpt(object, errors);
    Some(DatasheetContext {
        filename: filename?,
        page_count,
        specs,
        excerpt,
    })
}

fn silhouette_filename(object: &Map<String, Value>, errors: &mut Errors) -> Option<String> {
    let location = "body.silhouette_context.filename";
    let Some(value) = object.get("filename") else {
        errors.push(location.to_owned(), "missing", "Field required");
        return None;
    };
    let Value::String(raw) = value else {
        errors.push(
            location.to_owned(),
            "string_type",
            "Input should be a valid string",
        );
        return None;
    };
    let text = strip(raw);
    let length = text.chars().count();
    if length == 0 {
        errors.push(
            location.to_owned(),
            "string_too_short",
            "String should have at least 1 character",
        );
        return None;
    }
    if length > MAX_SILHOUETTE_FILENAME_LENGTH {
        errors.push(
            location.to_owned(),
            "string_too_long",
            &format!(
                "String should have at most {MAX_SILHOUETTE_FILENAME_LENGTH} characters"
            ),
        );
        return None;
    }
    if text.chars().any(char::is_control) {
        errors.push(
            location.to_owned(),
            "value_error",
            "Value error, the filename must not contain control characters",
        );
        return None;
    }
    Some(text)
}

fn silhouette_plane(object: &Map<String, Value>, errors: &mut Errors) -> Option<String> {
    let location = "body.silhouette_context.plane";
    let Some(value) = object.get("plane") else {
        errors.push(location.to_owned(), "missing", "Field required");
        return None;
    };
    let Value::String(raw) = value else {
        errors.push(
            location.to_owned(),
            "enum",
            &enum_message(SILHOUETTE_PLANES),
        );
        return None;
    };
    let text = strip(raw);
    if SILHOUETTE_PLANES.contains(&text.as_str()) {
        Some(text)
    } else {
        errors.push(
            location.to_owned(),
            "enum",
            &enum_message(SILHOUETTE_PLANES),
        );
        None
    }
}

fn silhouette_dimension(
    object: &Map<String, Value>,
    key: &str,
    errors: &mut Errors,
) -> Option<f64> {
    let location = format!("body.silhouette_context.{key}");
    let Some(value) = object.get(key) else {
        errors.push(location, "missing", "Field required");
        return None;
    };
    let Some(number) = value.as_f64() else {
        errors.push(location, "number_type", "Input should be a valid number");
        return None;
    };
    if !number.is_finite()
        || number < MIN_SILHOUETTE_DIMENSION_MM
        || number > MAX_SILHOUETTE_DIMENSION_MM
    {
        errors.push(
            location,
            "value_error",
            &format!(
                "Value error, {key} must be a finite number between 0.1 and 5000"
            ),
        );
        return None;
    }
    Some(number)
}

fn silhouette_points(object: &Map<String, Value>, errors: &mut Errors) -> Option<Vec<[f64; 2]>> {
    let location = "body.silhouette_context.points";
    let Some(value) = object.get("points") else {
        errors.push(location.to_owned(), "missing", "Field required");
        return None;
    };
    let Value::Array(items) = value else {
        errors.push(
            location.to_owned(),
            "list_type",
            "Input should be a valid list",
        );
        return None;
    };
    if items.len() < MIN_SILHOUETTE_POINTS || items.len() > MAX_SILHOUETTE_POINTS {
        errors.push(
            location.to_owned(),
            "value_error",
            &format!(
                "Value error, a polygon needs {MIN_SILHOUETTE_POINTS} to {MAX_SILHOUETTE_POINTS} points, not {}",
                items.len()
            ),
        );
        return None;
    }
    let mut points = Vec::with_capacity(items.len());
    let mut valid = true;
    for (index, item) in items.iter().enumerate() {
        let item_location = format!("body.silhouette_context.points.{index}");
        let Value::Array(pair) = item else {
            errors.push(
                item_location,
                "value_error",
                "Value error, points must be a list of [x, y] pairs",
            );
            valid = false;
            continue;
        };
        if pair.len() != 2 {
            errors.push(
                item_location,
                "value_error",
                "Value error, points must be a list of [x, y] pairs",
            );
            valid = false;
            continue;
        }
        let mut point = [0.0_f64; 2];
        let mut point_valid = true;
        for (axis, entry) in pair.iter().enumerate() {
            let field = format!("{item_location}.{axis}");
            let Some(number) = entry.as_f64() else {
                errors.push(field, "number_type", "Input should be a valid number");
                point_valid = false;
                valid = false;
                continue;
            };
            if !number.is_finite() || number.abs() > MAX_SILHOUETTE_COORDINATE_MM {
                errors.push(
                    field,
                    "value_error",
                    "Value error, coordinate must be a finite number within ±5000",
                );
                point_valid = false;
                valid = false;
                continue;
            }
            point[axis] = number;
        }
        if point_valid {
            points.push(point);
        }
    }
    if !valid {
        return None;
    }
    for index in 0..points.len() {
        let here = points[index];
        let next = points[(index + 1) % points.len()];
        if (here[0] - next[0]).abs() < MIN_SILHOUETTE_EDGE_MM
            && (here[1] - next[1]).abs() < MIN_SILHOUETTE_EDGE_MM
        {
            errors.push(
                location.to_owned(),
                "value_error",
                "Value error, a polygon must not repeat a point; it closes itself, so leave out the first point at the end",
            );
            return None;
        }
    }
    let mut twice_area = 0.0;
    for index in 0..points.len() {
        let [u0, v0] = points[index];
        let [u1, v1] = points[(index + 1) % points.len()];
        twice_area += u0 * v1 - u1 * v0;
    }
    if twice_area.abs() / 2.0 < MIN_SILHOUETTE_AREA_MM2 {
        errors.push(
            location.to_owned(),
            "value_error",
            "Value error, a polygon must enclose an area",
        );
        return None;
    }
    Some(points)
}

fn silhouette_context_field(
    map: &Map<String, Value>,
    errors: &mut Errors,
) -> Option<SilhouetteContext> {
    let value = map.get("silhouette_context")?;
    if value.is_null() {
        return None;
    }
    let Value::Object(object) = value else {
        errors.push(
            "body.silhouette_context".to_owned(),
            "model_attributes_type",
            "Input should be a valid dictionary or object to extract fields from",
        );
        return None;
    };
    for key in object.keys() {
        if !SILHOUETTE_KNOWN_KEYS.contains(&key.as_str()) {
            errors.push(
                format!("body.silhouette_context.{key}"),
                "extra_forbidden",
                "Extra inputs are not permitted",
            );
        }
    }
    let filename = silhouette_filename(object, errors);
    let plane = silhouette_plane(object, errors);
    let width_mm = silhouette_dimension(object, "width_mm", errors);
    let height_mm = silhouette_dimension(object, "height_mm", errors);
    let points = silhouette_points(object, errors);
    Some(SilhouetteContext {
        filename: filename?,
        plane: plane?,
        width_mm: width_mm?,
        height_mm: height_mm?,
        points: points?,
    })
}

fn matches_pattern(value: &str, pattern: &str) -> bool {
    // Only the fixed Studio patterns are needed here; all of them are simple
    // ASCII classes and anchors.
    if pattern == INTEGRATION_ID_PATTERN || pattern == CAD_PROVIDER_PATTERN {
        let mut chars = value.chars();
        let Some(first) = chars.next() else {
            return false;
        };
        if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
            return false;
        }
        if value.chars().count() > 64 {
            return false;
        }
        return chars.all(|character| {
            character.is_ascii_lowercase()
                || character.is_ascii_digit()
                || matches!(character, '.' | '_' | '-')
        });
    }
    if pattern == CONVERSATION_ID_PATTERN {
        return !value.is_empty()
            && value.chars().count() <= 128
            && value
                .chars()
                .all(|character| character.is_ascii_alphanumeric() || "._:-".contains(character));
    }
    if pattern == MODEL_ID_PATTERN {
        return !value.is_empty()
            && value.chars().count() <= 256
            && value
                .chars()
                .all(|character| character.is_ascii_alphanumeric() || "._:/-".contains(character));
    }
    false
}

/// The closed ADR-0011 set of CAD providers.
pub const CAD_PROVIDER_IDS: &[&str] = &["opencascade", "freecad", "solidedge"];

/// The optional CAD provider of a chat turn.
///
/// The set is closed, like the source's `CadProviderId` enum: any other
/// value is an enum refusal, not a pattern refusal.
fn optional_cad_provider(
    map: &Map<String, Value>,
    name: &str,
    errors: &mut Errors,
) -> Option<String> {
    match map.get(name) {
        None | Some(Value::Null) => None,
        Some(Value::String(raw)) => {
            let text = strip(raw);
            if CAD_PROVIDER_IDS.contains(&text.as_str()) {
                Some(text)
            } else {
                errors.push(
                    format!("body.{name}"),
                    "enum",
                    &enum_message(CAD_PROVIDER_IDS),
                );
                None
            }
        }
        Some(_) => {
            errors.push(
                format!("body.{name}"),
                "enum",
                &enum_message(CAD_PROVIDER_IDS),
            );
            None
        }
    }
}

fn bool_field(map: &Map<String, Value>, name: &str, default: bool, errors: &mut Errors) -> bool {
    let Some(value) = map.get(name) else {
        return default;
    };
    match value {
        Value::Bool(value) => *value,
        Value::Number(number) => {
            let text = number.to_string();
            if let Ok(integer) = text.parse::<i64>() {
                match integer {
                    0 => return false,
                    1 => return true,
                    _ => {}
                }
            } else if let Ok(value) = text.parse::<f64>() {
                if value == 0.0 {
                    return false;
                }
                if value == 1.0 {
                    return true;
                }
            }
            errors.push(
                format!("body.{name}"),
                "bool_parsing",
                "Input should be a valid boolean, unable to interpret input",
            );
            default
        }
        Value::String(text) => match text.to_ascii_lowercase().as_str() {
            "0" | "off" | "f" | "false" | "n" | "no" => false,
            "1" | "on" | "t" | "true" | "y" | "yes" => true,
            _ => {
                errors.push(
                    format!("body.{name}"),
                    "bool_parsing",
                    "Input should be a valid boolean, unable to interpret input",
                );
                default
            }
        },
        _ => {
            errors.push(
                format!("body.{name}"),
                "bool_parsing",
                "Input should be a valid boolean, unable to interpret input",
            );
            default
        }
    }
}

/// The opt-in Concept Mode flag: missing or `null` means `false`; only a JSON
/// boolean is accepted.
fn concept_mode_field(map: &Map<String, Value>, errors: &mut Errors) -> bool {
    match map.get("concept_mode") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(value)) => *value,
        Some(_) => {
            errors.push(
                "body.concept_mode".to_owned(),
                "bool_type",
                "Input should be a valid boolean",
            );
            false
        }
    }
}

#[cfg(feature = "native-primitives")]
fn parameters_field(map: &Map<String, Value>, name: &str, errors: &mut Errors) -> Option<Value> {
    let value = map.get(name)?;
    if value.is_null() {
        return None;
    }
    let Value::Object(object) = value else {
        errors.push(
            format!("body.{name}"),
            "dict_type",
            "Input should be a valid dictionary",
        );
        return None;
    };
    if object.len() > MAX_PARAMETERS_ENTRIES {
        errors.push(
            format!("body.{name}"),
            "value_error",
            &format!(
                "Value error, parameters cannot declare more than {MAX_PARAMETERS_ENTRIES} entries"
            ),
        );
        return None;
    }
    let mut clean = Map::new();
    for (key, entry) in object {
        let key = strip(key);
        if key.is_empty() || key.chars().count() > MAX_PARAMETER_KEY_LENGTH {
            errors.push(
                format!("body.{name}"),
                "value_error",
                "Value error, parameter names must be nonempty and bounded",
            );
            return None;
        }
        match entry {
            Value::Bool(_) => {
                errors.push(
                    format!("body.{name}"),
                    "value_error",
                    "Value error, parameter values must not be booleans",
                );
                return None;
            }
            Value::Number(_) => {}
            Value::String(text) => {
                if text.is_empty() || text.chars().count() > MAX_PARAMETER_STRING_VALUE_LENGTH {
                    errors.push(
                        format!("body.{name}"),
                        "value_error",
                        "Value error, string parameter values are bounded",
                    );
                    return None;
                }
            }
            _ => {
                errors.push(
                    format!("body.{name}"),
                    "value_error",
                    "Value error, parameter values must be numbers or bounded strings",
                );
                return None;
            }
        }
        clean.insert(key, entry.clone());
    }
    Some(Value::Object(clean))
}

fn report_extras(map: &Map<String, Value>, known: &[&str], errors: &mut Errors) {
    for key in map.keys() {
        if !known.contains(&key.as_str()) {
            errors.push(
                format!("body.{key}"),
                "extra_forbidden",
                "Extra inputs are not permitted",
            );
        }
    }
}

fn invalid(details: Vec<String>) -> FlatError {
    FlatError::new(422, "invalid_request", VALIDATION_MESSAGE, details)
}

#[cfg(feature = "native-primitives")]
/// Validate a preview request.
///
/// # Errors
///
/// Returns the bounded 422 envelope details.
pub fn validate_preview(map: &Map<String, Value>) -> Result<PreviewRequest, FlatError> {
    let mut errors = Errors::new();
    let kind = required_enum(
        map,
        "kind",
        &["box", "cylinder", "sphere"],
        PrimitiveKind::from_variant,
        &mut errors,
    );
    let parameters = parameters_field(map, "parameters", &mut errors);
    report_extras(map, &["kind", "parameters"], &mut errors);
    match (kind, errors.finish()) {
        (Some(kind), None) => Ok(PreviewRequest { kind, parameters }),
        (_, Some(details)) => Err(invalid(details)),
        (None, None) => Err(invalid(vec![])),
    }
}

#[cfg(feature = "native-primitives")]
/// Validate an export request.
///
/// # Errors
///
/// Returns the bounded 422 envelope details.
pub fn validate_export(map: &Map<String, Value>) -> Result<ExportRequest, FlatError> {
    let mut errors = Errors::new();
    let kind = required_enum(
        map,
        "kind",
        &["box", "cylinder", "sphere"],
        PrimitiveKind::from_variant,
        &mut errors,
    );
    let parameters = parameters_field(map, "parameters", &mut errors);
    let format = required_enum(
        map,
        "format",
        &["stl", "step"],
        ExportFormat::from_variant,
        &mut errors,
    );
    report_extras(map, &["kind", "parameters", "format"], &mut errors);
    match (kind, format, errors.finish()) {
        (Some(kind), Some(format), None) => Ok(ExportRequest {
            kind,
            parameters,
            format,
        }),
        (_, _, Some(details)) => Err(invalid(details)),
        _ => Err(invalid(vec![])),
    }
}

#[cfg(feature = "native-primitives")]
/// Validate a handoff request.
///
/// # Errors
///
/// Returns the bounded 422 envelope details.
pub fn validate_handoff(map: &Map<String, Value>) -> Result<HandoffRequest, FlatError> {
    let mut errors = Errors::new();
    let integration_id = required_string(
        map,
        "integration_id",
        1,
        64,
        Some(INTEGRATION_ID_PATTERN),
        &mut errors,
    );
    let kind = required_enum(
        map,
        "kind",
        &["box", "cylinder", "sphere"],
        PrimitiveKind::from_variant,
        &mut errors,
    );
    let parameters = parameters_field(map, "parameters", &mut errors);
    let format = required_enum(
        map,
        "format",
        &["stl", "step"],
        ExportFormat::from_variant,
        &mut errors,
    );
    report_extras(
        map,
        &["integration_id", "kind", "parameters", "format"],
        &mut errors,
    );
    match (integration_id, kind, format, errors.finish()) {
        (Some(integration_id), Some(kind), Some(format), None) => Ok(HandoffRequest {
            integration_id,
            kind,
            parameters,
            format,
        }),
        (_, _, _, Some(details)) => Err(invalid(details)),
        _ => Err(invalid(vec![])),
    }
}

/// Validate a chat request.
///
/// # Errors
///
/// Returns the bounded 422 envelope details.
pub fn validate_chat(map: &Map<String, Value>) -> Result<ChatRequest, FlatError> {
    let mut errors = Errors::new();
    if let Some(provider) = map.get("provider").and_then(Value::as_str) {
        if is_removed_cli_provider(provider) {
            return Err(invalid(vec![removed_cli_message(provider)]));
        }
    }
    let provider = required_enum(
        map,
        "provider",
        crate::providers::PROVIDER_IDS.as_slice(),
        ProviderId::from_variant,
        &mut errors,
    );
    let model = optional_string(
        map,
        "model",
        MAX_MODEL_ID_LENGTH,
        Some(MODEL_ID_PATTERN),
        &mut errors,
    );
    let prompt = required_string(map, "prompt", 1, MAX_PROMPT_LENGTH, None, &mut errors);
    let allow_remote = bool_field(map, "allow_remote", false, &mut errors);
    let concept_mode = concept_mode_field(map, &mut errors);
    let conversation_id = optional_string(
        map,
        "conversation_id",
        MAX_CONVERSATION_ID_LENGTH,
        Some(CONVERSATION_ID_PATTERN),
        &mut errors,
    );
    let cad_provider = optional_cad_provider(map, "cad_provider", &mut errors);
    let base_design_id = optional_plain_string(map, "base_design_id", &mut errors);
    let focus = optional_focus(map, "focus", &mut errors);
    let parts = names_field(map, "parts", &mut errors);
    if parts.is_some() && base_design_id.is_none() {
        errors.push(
            "body.parts".to_owned(),
            "value_error",
            "Parts require base_design_id",
        );
    }
    let retry_parts = names_field(map, "retry_parts", &mut errors);
    if retry_parts.as_ref().is_some_and(Vec::is_empty) {
        errors.push(
            "body.retry_parts".to_owned(),
            "too_short",
            "Name at least one part to retry",
        );
    }
    if retry_parts.is_some() && base_design_id.is_none() {
        errors.push(
            "body.retry_parts".to_owned(),
            "value_error",
            "Retrying parts requires base_design_id",
        );
    }
    let history = history_field(map, &mut errors);
    let reference_step = reference_step_field(map, &mut errors);
    let analysis_context = analysis_context_field(map, &mut errors);
    let datasheet_context = datasheet_context_field(map, &mut errors);
    let silhouette_context = silhouette_context_field(map, &mut errors);
    let reasoning = if map.contains_key("reasoning") {
        required_enum(
            map,
            "reasoning",
            &["auto", "off", "low", "medium", "high"],
            |value| {
                use crate::providers::remote::Reasoning;
                match value {
                    "auto" => Some(Reasoning::Default),
                    "off" => Some(Reasoning::Off),
                    "low" => Some(Reasoning::Low),
                    "medium" => Some(Reasoning::Medium),
                    "high" => Some(Reasoning::High),
                    _ => None,
                }
            },
            &mut errors,
        )
    } else {
        None
    };
    report_extras(
        map,
        &[
            "provider",
            "model",
            "prompt",
            "allow_remote",
            "concept_mode",
            "conversation_id",
            "cad_provider",
            "base_design_id",
            "focus",
            "parts",
            "retry_parts",
            "history",
            "reasoning",
            "reference_step",
            "analysis_context",
            "datasheet_context",
            "silhouette_context",
        ],
        &mut errors,
    );
    match (provider, prompt, errors.finish()) {
        (Some(provider), Some(prompt), None) => Ok(ChatRequest {
            provider,
            model,
            prompt,
            allow_remote,
            concept_mode,
            reasoning,
            conversation_id,
            cad_provider,
            base_design_id,
            focus,
            parts,
            retry_parts,
            history,
            reference_step,
            analysis_context,
            datasheet_context,
            silhouette_context,
        }),
        (_, _, Some(details)) => Err(invalid(details)),
        _ => Err(invalid(vec![])),
    }
}

/// The provider ids the settings route accepts: every API-key provider and
/// every local provider, never the built-in helper.
fn settings_provider_ids() -> Vec<&'static str> {
    crate::providers::registry::PROVIDERS
        .iter()
        .filter(|spec| spec.kind != crate::providers::registry::ProviderKind::Builtin)
        .map(|spec| spec.id)
        .collect()
}

/// Validate a settings update.
///
/// # Errors
///
/// Returns the bounded 422 envelope details.
pub fn validate_settings(map: &Map<String, Value>) -> Result<UpdateSettingsRequest, FlatError> {
    let mut errors = Errors::new();
    if let Some(provider) = map.get("provider").and_then(Value::as_str) {
        if is_removed_cli_provider(provider) {
            return Err(invalid(vec![removed_cli_message(provider)]));
        }
    }
    let providers = settings_provider_ids();
    let provider = required_enum(
        map,
        "provider",
        &providers,
        ProviderId::from_variant,
        &mut errors,
    );
    let api_key = match map.get("api_key") {
        None => ApiKeyField::Absent,
        Some(Value::Null) => ApiKeyField::Clear,
        Some(Value::String(raw)) => {
            if raw.chars().count() > 256 {
                errors.push(
                    "body.api_key".to_owned(),
                    "string_too_long",
                    "String should have at most 256 characters",
                );
                ApiKeyField::Absent
            } else {
                ApiKeyField::Set(raw.clone())
            }
        }
        Some(_) => {
            errors.push(
                "body.api_key".to_owned(),
                "string_type",
                "Input should be a valid string",
            );
            ApiKeyField::Absent
        }
    };
    let options = match map.get("options") {
        None | Some(Value::Null) => None,
        Some(Value::Object(values)) => {
            let mut parsed = BTreeMap::new();
            for (name, value) in values {
                match value {
                    Value::Null => {
                        parsed.insert(name.clone(), None);
                    }
                    Value::String(raw) => {
                        if raw.chars().count() > MAX_PROVIDER_OPTION_LENGTH {
                            errors.push(
                                format!("body.options.{name}"),
                                "string_too_long",
                                &format!(
                                    "String should have at most {MAX_PROVIDER_OPTION_LENGTH} characters"
                                ),
                            );
                        } else {
                            parsed.insert(name.clone(), Some(raw.clone()));
                        }
                    }
                    _ => errors.push(
                        format!("body.options.{name}"),
                        "string_type",
                        "Input should be a valid string",
                    ),
                }
            }
            Some(parsed)
        }
        Some(_) => {
            errors.push(
                "body.options".to_owned(),
                "dict_type",
                "Input should be a valid dictionary",
            );
            None
        }
    };
    report_extras(map, &["provider", "api_key", "options"], &mut errors);
    match (provider, errors.finish()) {
        (Some(provider), None) => Ok(UpdateSettingsRequest {
            provider,
            api_key,
            options,
        }),
        (_, Some(details)) => Err(invalid(details)),
        _ => Err(invalid(vec![])),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_retry_parts_are_bounded_and_require_a_base() {
        let base = "a".repeat(64);
        let parse = |value: Value| validate_chat(value.as_object().unwrap());
        let request = parse(serde_json::json!({"provider":"local", "prompt":"x", "base_design_id":base, "retry_parts":[" cap "]})).unwrap();
        assert_eq!(request.retry_parts, Some(vec!["cap".to_owned()]));
        assert!(parse(serde_json::json!({"provider":"local", "prompt":"x", "base_design_id":base, "retry_parts":[]})).is_err());
        assert!(
            parse(serde_json::json!({"provider":"local", "prompt":"x", "retry_parts":["cap"]}))
                .is_err()
        );
    }

    #[test]
    fn chat_parts_are_trimmed_bounded_and_require_a_base() {
        let parse = |value: Value| validate_chat(value.as_object().unwrap());
        let base = "a".repeat(64);
        let request = parse(serde_json::json!({"provider":"local", "prompt":"x", "base_design_id":base, "parts":[" nut "]})).unwrap();
        assert_eq!(request.parts, Some(vec!["nut".to_owned()]));
        for parts in [
            serde_json::json!([""]),
            serde_json::json!(["x".repeat(65)]),
            serde_json::json!(vec!["x"; 65]),
        ] {
            assert!(parse(serde_json::json!({"provider":"local", "prompt":"x", "base_design_id":base, "parts":parts})).is_err());
        }
        assert!(
            parse(serde_json::json!({"provider":"local", "prompt":"x", "parts":["nut"]})).is_err()
        );
    }

    fn map(text: &str) -> Map<String, Value> {
        match serde_json::from_str(text).unwrap() {
            Value::Object(map) => map,
            _ => unreachable!(),
        }
    }

    #[cfg(feature = "native-primitives")]
    #[test]
    fn reasoning_values_are_validated() {
        for value in ["auto", "off", "low", "medium", "high"] {
            let map = serde_json::json!({"provider":"local", "prompt":"x", "reasoning":value});
            assert!(validate_chat(map.as_object().unwrap()).is_ok());
        }
        let map = serde_json::json!({"provider":"local", "prompt":"x", "reasoning":"extreme"});
        assert!(validate_chat(map.as_object().unwrap()).is_err());
    }

    #[test]
    fn enum_and_extra_errors_match_pydantic() {
        let error = validate_preview(&map(r#"{"kind":"torus","nope":1}"#)).unwrap_err();
        assert_eq!(
            error.details,
            vec![
                "body.kind: enum: Input should be 'box', 'cylinder' or 'sphere'".to_owned(),
                "body.nope: extra_forbidden: Extra inputs are not permitted".to_owned(),
            ]
        );
    }

    #[cfg(feature = "native-primitives")]
    #[test]
    fn conversation_ids_match_their_documented_pattern() {
        for good in ["probe-1", "conv_2026.11.10:a", "A", &"x".repeat(128)] {
            assert!(matches_pattern(good, CONVERSATION_ID_PATTERN), "{good}");
        }
        for bad in ["", "has space", "slash/no", "uni\u{e9}", &"x".repeat(129)] {
            assert!(!matches_pattern(bad, CONVERSATION_ID_PATTERN), "{bad}");
        }
    }

    #[test]
    fn parameter_keys_are_stripped_and_validated() {
        let request =
            validate_preview(&map(r#"{"kind":"box","parameters":{" size_x ":2}}"#)).unwrap();
        assert_eq!(
            request.parameters.unwrap()["size_x"],
            Value::Number(2.into())
        );
        let error =
            validate_preview(&map(r#"{"kind":"box","parameters":{"size_x":true}}"#)).unwrap_err();
        assert_eq!(
            error.details,
            vec![
                "body.parameters: value_error: Value error, parameter values must not be booleans"
                    .to_owned()
            ]
        );
    }

    #[test]
    fn chat_prompt_is_stripped_and_boolean_aliases_work() {
        let request = validate_chat(&map(
            r#"{"provider":"local","prompt":" x ","allow_remote":"yes"}"#,
        ))
        .unwrap();
        assert_eq!(request.prompt, "x");
        assert!(request.allow_remote);
    }

    #[test]
    fn the_edit_turn_fields_are_trimmed_and_bounded() {
        let design_id = "a".repeat(64);
        let request = validate_chat(&map(&format!(
            r#"{{"provider":"openrouter","prompt":"x","base_design_id":" {design_id} ","focus":" the hole\n "}}"#
        )))
        .unwrap();
        assert_eq!(request.base_design_id.as_deref(), Some(design_id.as_str()));
        assert_eq!(request.focus.as_deref(), Some("the hole"));

        // An empty field is absent, not an error.
        let request = validate_chat(&map(
            r#"{"provider":"local","prompt":"x","base_design_id":"  ","focus":""}"#,
        ))
        .unwrap();
        assert!(request.base_design_id.is_none());
        assert!(request.focus.is_none());

        let error = validate_chat(&map(&format!(
            r#"{{"provider":"openrouter","prompt":"x","focus":"{}"}}"#,
            "x".repeat(MAX_FOCUS_LENGTH + 1)
        )))
        .unwrap_err();
        assert_eq!(
            error.details,
            vec![
                "body.focus: string_too_long: String should have at most 1024 characters"
                    .to_owned()
            ]
        );

        let error = validate_chat(&map(
            r#"{"provider":"openrouter","prompt":"x","focus":"a\tb"}"#,
        ))
        .unwrap_err();
        assert_eq!(
            error.details,
            vec![
                "body.focus: value_error: Value error, the focus must not contain control characters other than newline".to_owned()
            ]
        );

        let error = validate_chat(&map(
            r#"{"provider":"openrouter","prompt":"x","base_design_id":7}"#,
        ))
        .unwrap_err();
        assert_eq!(
            error.details,
            vec!["body.base_design_id: string_type: Input should be a valid string".to_owned()]
        );
    }

    #[test]
    fn boolean_numbers_follow_pydantic() {
        for (value, expected) in [
            ("1.0", true),
            ("0.0", false),
            ("-0.0", false),
            ("1e0", true),
        ] {
            let request = validate_chat(&map(&format!(
                r#"{{"provider":"local","prompt":"x","allow_remote":{value}}}"#
            )))
            .unwrap();
            assert_eq!(request.allow_remote, expected, "value {value}");
        }
        assert!(
            validate_chat(&map(
                r#"{"provider":"local","prompt":"x","allow_remote":2.0}"#
            ))
            .is_err()
        );
    }

    #[test]
    fn concept_mode_defaults_false_accepts_booleans_and_rejects_non_booleans() {
        let default = validate_chat(&map(r#"{"provider":"local","prompt":"x"}"#)).unwrap();
        assert!(!default.concept_mode);

        let null = validate_chat(&map(
            r#"{"provider":"local","prompt":"x","concept_mode":null}"#,
        ))
        .unwrap();
        assert!(!null.concept_mode);

        let off = validate_chat(&map(
            r#"{"provider":"local","prompt":"x","concept_mode":false}"#,
        ))
        .unwrap();
        assert!(!off.concept_mode);

        let on = validate_chat(&map(
            r#"{"provider":"local","prompt":"x","concept_mode":true}"#,
        ))
        .unwrap();
        assert!(on.concept_mode);

        for bad in [
            r#"{"provider":"local","prompt":"x","concept_mode":"yes"}"#,
            r#"{"provider":"local","prompt":"x","concept_mode":1}"#,
            r#"{"provider":"local","prompt":"x","concept_mode":[]}"#,
        ] {
            let error = validate_chat(&map(bad)).unwrap_err();
            assert_eq!(error.status, 422);
            assert_eq!(
                error.details,
                vec![
                    "body.concept_mode: bool_type: Input should be a valid boolean".to_owned()
                ],
                "{bad}"
            );
        }
    }

    #[cfg(feature = "native-primitives")]
    #[test]
    fn nonstandard_constants_preserve_the_finite_error_branch() {
        let map = parse_json_body(
            br#"{"kind":"box","parameters":{"size_z":NaN}}"#,
            Some("application/json"),
        )
        .unwrap();
        let request = validate_preview(&map).unwrap();
        let geometry = dawn_cad_geometry::build_primitive_json("box", request.parameters.as_ref());
        assert_eq!(
            geometry.unwrap_err().message(),
            "size_z must be a finite number"
        );
    }

    #[test]
    fn chat_history_is_optional_and_preserved_verbatim() {
        let request = validate_chat(&map(r#"{"provider":"local","prompt":"x"}"#)).unwrap();
        assert!(request.history.is_empty());

        let request = validate_chat(&map(
            r#"{"provider":"local","prompt":"x","history":[{"role":"user","content":" first "},{"role":"assistant","content":"answer"}]}"#,
        ))
        .unwrap();
        assert_eq!(
            request.history,
            vec![
                ChatHistoryMessage {
                    role: ChatHistoryRole::User,
                    content: " first ".to_owned(),
                },
                ChatHistoryMessage {
                    role: ChatHistoryRole::Assistant,
                    content: "answer".to_owned(),
                },
            ]
        );
    }

    #[test]
    fn chat_history_bounds_and_types_are_refused() {
        let error = validate_chat(&map(
            r#"{"provider":"local","prompt":"x","history":"nope"}"#,
        ))
        .unwrap_err();
        assert_eq!(
            error.details,
            vec!["body.history: list_type: Input should be a valid list".to_owned()]
        );

        let error = validate_chat(&map(
            r#"{"provider":"local","prompt":"x","history":[{"role":"system","content":"x"},{"role":"user","content":""},{"role":"assistant","content":"x","extra":1}]}"#,
        ))
        .unwrap_err();
        assert_eq!(
            error.details,
            vec![
                "body.history.0.role: enum: Input should be 'user' or 'assistant'".to_owned(),
                "body.history.1.content: string_too_short: String should have at least 1 character"
                    .to_owned(),
                "body.history.2.extra: extra_forbidden: Extra inputs are not permitted".to_owned(),
            ]
        );

        let too_long = "x".repeat(MAX_HISTORY_MESSAGE_LENGTH + 1);
        let error = validate_chat(&map(&format!(
            r#"{{"provider":"local","prompt":"x","history":[{{"role":"user","content":"{too_long}"}}]}}"#
        )))
        .unwrap_err();
        assert_eq!(
            error.details,
            vec![
                "body.history.0.content: string_too_long: String should have at most 32768 characters"
                    .to_owned()
            ]
        );
    }

    #[test]
    fn chat_history_message_and_total_limits_are_refused() {
        let messages: Vec<String> = (0..MAX_HISTORY_MESSAGES + 1)
            .map(|_| r#"{"role":"user","content":"x"}"#.to_owned())
            .collect();
        let error = validate_chat(&map(&format!(
            r#"{{"provider":"local","prompt":"x","history":[{}]}}"#,
            messages.join(",")
        )))
        .unwrap_err();
        assert_eq!(
            error.details,
            vec![
                "body.history: too_long: List should have at most 24 items after validation, not 25"
                    .to_owned()
            ]
        );

        let message = format!(
            r#"{{"role":"user","content":"{}"}}"#,
            "x".repeat(MAX_HISTORY_MESSAGE_LENGTH)
        );
        let accepted = (0..4).map(|_| message.clone()).collect::<Vec<_>>();
        assert!(
            validate_chat(&map(&format!(
                r#"{{"provider":"local","prompt":"x","history":[{}]}}"#,
                accepted.join(",")
            )))
            .is_ok()
        );
        let refused = (0..5).map(|_| message.clone()).collect::<Vec<_>>();
        let error = validate_chat(&map(&format!(
            r#"{{"provider":"local","prompt":"x","history":[{}]}}"#,
            refused.join(",")
        )))
        .unwrap_err();
        assert_eq!(
            error.details,
            vec![
                "body: value_error: Value error, history cannot exceed 131072 characters in total"
                    .to_owned()
            ]
        );
    }

    #[test]
    fn the_current_prompt_keeps_its_character_cap_with_history() {
        let prompt = "x".repeat(MAX_PROMPT_LENGTH);
        assert!(
            validate_chat(&map(&format!(
                r#"{{"provider":"local","prompt":"{prompt}","history":[{{"role":"user","content":"prior"}}]}}"#
            )))
            .is_ok()
        );
        let error = validate_chat(&map(&format!(
            r#"{{"provider":"local","prompt":"{}","history":[{{"role":"user","content":"prior"}}]}}"#,
            "x".repeat(MAX_PROMPT_LENGTH + 1)
        )))
        .unwrap_err();
        assert_eq!(
            error.details,
            vec![
                "body.prompt: string_too_long: String should have at most 32768 characters"
                    .to_owned()
            ]
        );
    }

    #[test]
    fn json_parse_errors_carry_the_pydantic_offset() {
        match parse_json_body(b"{", Some("application/json")) {
            Err(RequestParseError::InvalidJson(offset)) => assert_eq!(offset, 1),
            other => panic!("unexpected {other:?}"),
        }
        match parse_json_body(b"{\"kind\":\"box\"} trailing", Some("application/json")) {
            Err(RequestParseError::InvalidJson(offset)) => assert_eq!(offset, 15),
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn reference_step_is_optional_and_parsed_strictly() {
        let request = validate_chat(&map(r#"{"provider":"local","prompt":"x"}"#)).unwrap();
        assert!(request.reference_step.is_none());
        let request = validate_chat(&map(
            r#"{"provider":"local","prompt":"x","reference_step":null}"#,
        ))
        .unwrap();
        assert!(request.reference_step.is_none());

        let request = validate_chat(&map(
            r#"{"provider":"local","prompt":"x","reference_step":{"filename":" nema17-motor.step ","min_mm":[-21,-21,0],"max_mm":[21,21,48],"size_mm":[42,42,48],"centroid_mm":[0,0,24],"volume_mm3":79840.5,"solids":1,"notes":"  mount with M3 screws\nkeep clear  "}}"#,
        ))
        .unwrap();
        let context = request.reference_step.unwrap();
        assert_eq!(
            context,
            ReferenceStepContext {
                filename: "nema17-motor.step".to_owned(),
                min_mm: [-21.0, -21.0, 0.0],
                max_mm: [21.0, 21.0, 48.0],
                size_mm: [42.0, 42.0, 48.0],
                centroid_mm: Some([0.0, 0.0, 24.0]),
                volume_mm3: Some(79840.5),
                solids: 1,
                notes: Some("mount with M3 screws\nkeep clear".to_owned()),
                cylinders: Vec::new(),
                planes: Vec::new(),
            }
        );

        let request = validate_chat(&map(
            r#"{"provider":"local","prompt":"x","reference_step":{"filename":"part.step","min_mm":[0,0,0],"max_mm":[1,1,1],"size_mm":[1,1,1],"centroid_mm":null,"volume_mm3":null,"solids":0,"notes":"   "}}"#,
        ))
        .unwrap();
        let context = request.reference_step.unwrap();
        assert_eq!(context.centroid_mm, None);
        assert_eq!(context.volume_mm3, None);
        assert_eq!(context.notes, None);
        assert_eq!(context.solids, 0);
    }

    #[test]
    fn reference_step_rejects_invalid_geometry_and_metadata() {
        let base = serde_json::json!({
            "provider": "local",
            "prompt": "x",
            "reference_step": {
                "filename": "part.step",
                "min_mm": [0, 0, 0],
                "max_mm": [1, 1, 1],
                "size_mm": [1, 1, 1],
                "solids": 1
            }
        });
        let check = |value: Value| validate_chat(value.as_object().unwrap());
        let mutated = |set: &dyn Fn(&mut Value)| {
            let mut value = base.clone();
            set(&mut value["reference_step"]);
            check(value)
        };

        let non_finite = parse_json_body(
            br#"{"provider":"local","prompt":"x","reference_step":{"filename":"part.step","min_mm":[NaN,0,0],"max_mm":[1,1,1],"size_mm":[1,1,1],"solids":1}}"#,
            Some("application/json"),
        )
        .unwrap();
        assert!(validate_chat(&non_finite).is_err());

        assert!(mutated(&|step| {
            step["max_mm"] = serde_json::json!([100000.5, 1, 1]);
        })
        .is_err());
        assert!(mutated(&|step| {
            step["size_mm"] = serde_json::json!([1, -1, 1]);
        })
        .is_err());
        assert!(mutated(&|step| {
            step["volume_mm3"] = serde_json::json!(-1.0);
        })
        .is_err());
        for solids in [-1_i64, 1_000_001] {
            assert!(
                mutated(&|step| {
                    step["solids"] = serde_json::json!(solids);
                })
                .is_err(),
                "solids {solids}"
            );
        }
        assert!(mutated(&|step| {
            step["solids"] = serde_json::json!(1.5);
        })
        .is_err());

        for filename in ["", "bad\tname.step", "bad\nname.step"] {
            assert!(
                mutated(&|step| {
                    step["filename"] = serde_json::json!(filename);
                })
                .is_err(),
                "filename {filename:?}"
            );
        }
        let long_filename = "x".repeat(MAX_REFERENCE_FILENAME_LENGTH + 1);
        assert!(
            mutated(&|step| {
                step["filename"] = serde_json::json!(long_filename);
            })
            .is_err()
        );

        let long_notes = "n".repeat(MAX_REFERENCE_NOTES_LENGTH + 1);
        assert!(
            mutated(&|step| {
                step["notes"] = serde_json::json!(long_notes);
            })
            .is_err()
        );
        assert!(mutated(&|step| {
            step["notes"] = serde_json::json!("bad\tnote");
        })
        .is_err());

        let error = mutated(&|step| {
            step["unknown"] = serde_json::json!(true);
        })
        .unwrap_err();
        assert!(
            error
                .details
                .iter()
                .any(|detail| detail.contains("body.reference_step.unknown: extra_forbidden")),
            "{:?}",
            error.details
        );

        let not_object = map(r#"{"provider":"local","prompt":"x","reference_step":"nope"}"#);
        assert!(validate_chat(&not_object).is_err());
    }

    fn valid_reference_cylinder() -> Value {
        serde_json::json!({
            "origin_mm": [10.0, 10.0, 5.0],
            "axis": [0.0, 0.0, 1.0],
            "diameter_mm": 6.6,
            "length_mm": 10.0,
            "is_hole": true
        })
    }

    fn valid_reference_plane() -> Value {
        serde_json::json!({
            "origin_mm": [40.0, 25.0, 10.0],
            "normal": [0.0, 0.0, 1.0],
            "offset_mm": 10.0,
            "area_mm2": 3480.0
        })
    }

    fn reference_step_request_with(datums: Value) -> Value {
        let mut body = serde_json::json!({
            "provider": "local",
            "prompt": "x",
            "reference_step": {
                "filename": "part.step",
                "min_mm": [0, 0, 0],
                "max_mm": [80, 50, 10],
                "size_mm": [80, 50, 10],
                "solids": 1
            }
        });
        for (key, value) in datums.as_object().unwrap() {
            body["reference_step"][key] = value.clone();
        }
        body
    }

    #[test]
    fn reference_step_datums_are_optional_and_parsed_strictly() {
        let request = validate_chat(
            reference_step_request_with(serde_json::json!({}))
                .as_object()
                .unwrap(),
        )
        .unwrap();
        let context = request.reference_step.unwrap();
        assert!(context.cylinders.is_empty());
        assert!(context.planes.is_empty());

        let body = reference_step_request_with(serde_json::json!({
            "cylinders": [valid_reference_cylinder(), {
                "origin_mm": [40.0, 25.0, 14.0],
                "axis": [0.0, 0.0, 1.0],
                "diameter_mm": 22.0,
                "length_mm": 8.0,
                "is_hole": false
            }],
            "planes": [valid_reference_plane()]
        }));
        let context = validate_chat(body.as_object().unwrap())
            .unwrap()
            .reference_step
            .unwrap();
        assert_eq!(
            context.cylinders,
            vec![
                ReferenceStepCylinder {
                    origin_mm: [10.0, 10.0, 5.0],
                    axis: [0.0, 0.0, 1.0],
                    diameter_mm: 6.6,
                    length_mm: 10.0,
                    is_hole: true,
                },
                ReferenceStepCylinder {
                    origin_mm: [40.0, 25.0, 14.0],
                    axis: [0.0, 0.0, 1.0],
                    diameter_mm: 22.0,
                    length_mm: 8.0,
                    is_hole: false,
                },
            ]
        );
        assert_eq!(
            context.planes,
            vec![ReferenceStepPlane {
                origin_mm: [40.0, 25.0, 10.0],
                normal: [0.0, 0.0, 1.0],
                offset_mm: 10.0,
                area_mm2: 3480.0,
            }]
        );
    }

    #[test]
    fn reference_step_datums_enforce_caps_and_field_bounds() {
        let cycles_24 = vec![valid_reference_cylinder(); MAX_REFERENCE_CYLINDERS];
        assert!(
            validate_chat(
                reference_step_request_with(serde_json::json!({ "cylinders": cycles_24 }))
                    .as_object()
                    .unwrap()
            )
            .is_ok()
        );
        let cycles_25 = vec![valid_reference_cylinder(); MAX_REFERENCE_CYLINDERS + 1];
        let error = validate_chat(
            reference_step_request_with(serde_json::json!({ "cylinders": cycles_25 }))
                .as_object()
                .unwrap(),
        )
        .unwrap_err();
        assert!(
            error
                .details
                .iter()
                .any(|detail| detail.contains("body.reference_step.cylinders: too_long")),
            "{:?}",
            error.details
        );

        let planes_12 = vec![valid_reference_plane(); MAX_REFERENCE_PLANES];
        assert!(
            validate_chat(
                reference_step_request_with(serde_json::json!({ "planes": planes_12 }))
                    .as_object()
                    .unwrap()
            )
            .is_ok()
        );
        let planes_13 = vec![valid_reference_plane(); MAX_REFERENCE_PLANES + 1];
        let error = validate_chat(
            reference_step_request_with(serde_json::json!({ "planes": planes_13 }))
                .as_object()
                .unwrap(),
        )
        .unwrap_err();
        assert!(
            error
                .details
                .iter()
                .any(|detail| detail.contains("body.reference_step.planes: too_long")),
            "{:?}",
            error.details
        );

        let invalid_cylinders = [
            serde_json::json!({"axis": [0.0, 0.0, 0.0]}),
            serde_json::json!({"diameter_mm": 0.0}),
            serde_json::json!({"diameter_mm": -1.0}),
            serde_json::json!({"diameter_mm": 10_000.5}),
            serde_json::json!({"length_mm": 0.0}),
            serde_json::json!({"length_mm": -1.0}),
            serde_json::json!({"origin_mm": [100_001.0, 0.0, 0.0]}),
            serde_json::json!({"is_hole": "yes"}),
            serde_json::json!({"unknown": true}),
            serde_json::json!({"origin_mm": [0.0, 0.0]}),
        ];
        for patch in invalid_cylinders {
            let mut cylinder = valid_reference_cylinder();
            for (key, value) in patch.as_object().unwrap() {
                cylinder[key] = value.clone();
            }
            assert!(
                validate_chat(
                    reference_step_request_with(serde_json::json!({ "cylinders": [cylinder] }))
                        .as_object()
                        .unwrap()
                )
                .is_err(),
                "cylinder patch {patch}"
            );
        }

        let invalid_planes = [
            serde_json::json!({"normal": [0.0, 0.0, 0.0]}),
            serde_json::json!({"area_mm2": 0.0}),
            serde_json::json!({"area_mm2": -1.0}),
            serde_json::json!({"offset_mm": 100_001.0}),
            serde_json::json!({"offset_mm": -100_001.0}),
            serde_json::json!({"origin_mm": [-100_001.0, 0.0, 0.0]}),
            serde_json::json!({"unknown": true}),
        ];
        for patch in invalid_planes {
            let mut plane = valid_reference_plane();
            for (key, value) in patch.as_object().unwrap() {
                plane[key] = value.clone();
            }
            assert!(
                validate_chat(
                    reference_step_request_with(serde_json::json!({ "planes": [plane] }))
                        .as_object()
                        .unwrap()
                )
                .is_err(),
                "plane patch {patch}"
            );
        }
    }

    fn valid_analysis_context() -> Value {
        serde_json::json!({
            "design_id": "a".repeat(64),
            "solver": "CalculiX",
            "material": "AlSi10Mg",
            "fixed_face": "min_z",
            "load_face": "max_z",
            "load_n": 1500.0,
            "load_direction": [0.0, 0.0, -1.0],
            "target_safety_factor": 2.5,
            "status": "pass",
            "max_von_mises_mpa": 92.5,
            "max_displacement_mm": 0.125,
            "safety_factor": 3.2,
            "yield_strength_mpa": 296.0,
            "node_count": 18422,
            "element_count": 9140,
            "warnings": ["mesh converged"]
        })
    }

    fn validate_with_analysis_context(context: Value) -> Result<ChatRequest, FlatError> {
        let mut body = map(r#"{"provider":"local","prompt":"x"}"#);
        body.insert("analysis_context".to_owned(), context);
        validate_chat(&body)
    }

    #[test]
    fn analysis_context_is_optional_and_validates_the_measured_fea_contract() {
        let default = validate_chat(&map(r#"{"provider":"local","prompt":"x"}"#)).unwrap();
        assert!(default.analysis_context.is_none());

        let null = validate_with_analysis_context(Value::Null).unwrap();
        assert!(null.analysis_context.is_none());

        let request = validate_with_analysis_context(valid_analysis_context()).unwrap();
        let context = request.analysis_context.expect("analysis context");
        assert_eq!(context.design_id, "a".repeat(64));
        assert_eq!(context.solver, "CalculiX");
        assert_eq!(context.material, "AlSi10Mg");
        assert_eq!(context.fixed_face, "min_z");
        assert_eq!(context.load_face, "max_z");
        assert_eq!(context.load_n, 1500.0);
        assert_eq!(context.load_direction, [0.0, 0.0, -1.0]);
        assert_eq!(context.target_safety_factor, 2.5);
        assert_eq!(context.status, "pass");
        assert_eq!(context.max_von_mises_mpa, 92.5);
        assert_eq!(context.max_displacement_mm, 0.125);
        assert_eq!(context.safety_factor, 3.2);
        assert_eq!(context.yield_strength_mpa, 296.0);
        assert_eq!(context.node_count, Some(18422));
        assert_eq!(context.element_count, Some(9140));
        assert_eq!(context.warnings, vec!["mesh converged".to_owned()]);

        let minimal = serde_json::json!({
            "design_id": "b".repeat(64),
            "solver": " CalculiX ",
            "material": " Steel ",
            "fixed_face": "min_x",
            "load_face": "max_x",
            "load_n": 10,
            "load_direction": [-1, 0, 0],
            "target_safety_factor": 2,
            "status": "fail",
            "max_von_mises_mpa": 350,
            "max_displacement_mm": 0,
            "safety_factor": 0.85,
            "yield_strength_mpa": 300,
            "node_count": null,
            "element_count": null,
            "warnings": null
        });
        let request = validate_with_analysis_context(minimal).unwrap();
        let context = request.analysis_context.expect("minimal context");
        assert_eq!(context.solver, "CalculiX");
        assert_eq!(context.material, "Steel");
        assert_eq!(context.node_count, None);
        assert_eq!(context.element_count, None);
        assert!(context.warnings.is_empty());
    }

    #[test]
    fn analysis_context_rejects_invalid_faces_and_status() {
        for face in ["top", "max", "", "min_z "] {
            let mut context = valid_analysis_context();
            context["load_face"] = serde_json::json!(face);
            if face.trim() == "min_z" {
                assert!(validate_with_analysis_context(context).is_err());
            } else {
                assert!(validate_with_analysis_context(context).is_err(), "{face:?}");
            }
        }
        let mut same = valid_analysis_context();
        same["load_face"] = serde_json::json!("min_z");
        let error = validate_with_analysis_context(same).unwrap_err();
        assert!(
            error
                .details
                .iter()
                .any(|detail| detail.contains("load_face must differ from fixed_face")),
            "{:?}",
            error.details
        );
        for status in ["ok", "PASS", "", "completed"] {
            let mut context = valid_analysis_context();
            context["status"] = serde_json::json!(status);
            assert!(
                validate_with_analysis_context(context).is_err(),
                "status {status:?}"
            );
        }
    }

    #[test]
    fn analysis_context_rejects_out_of_range_numbers_and_bad_directions() {
        for (key, value) in [
            ("load_n", serde_json::json!(0.0)),
            ("load_n", serde_json::json!(-1.0)),
            ("load_n", serde_json::json!(10_000_001.0)),
            ("max_von_mises_mpa", serde_json::json!(0.0)),
            ("max_von_mises_mpa", serde_json::json!(-2.0)),
            ("max_displacement_mm", serde_json::json!(-0.01)),
            ("safety_factor", serde_json::json!(0.0)),
            ("yield_strength_mpa", serde_json::json!(0.0)),
            ("target_safety_factor", serde_json::json!(0.4)),
            ("target_safety_factor", serde_json::json!(20.1)),
        ] {
            let mut context = valid_analysis_context();
            context[key] = value;
            assert!(
                validate_with_analysis_context(context).is_err(),
                "{key} out of range"
            );
        }
        for direction in [
            serde_json::json!([0, 0, 0]),
            serde_json::json!([0, 1]),
            serde_json::json!([0, 1, "x"]),
            serde_json::json!("up"),
        ] {
            let mut context = valid_analysis_context();
            context["load_direction"] = direction;
            assert!(validate_with_analysis_context(context).is_err());
        }
        for (key, value) in [
            ("node_count", serde_json::json!(-1)),
            ("node_count", serde_json::json!(100_000_001_u64)),
            ("element_count", serde_json::json!(1.5)),
            ("element_count", serde_json::json!("many")),
        ] {
            let mut context = valid_analysis_context();
            context[key] = value;
            assert!(
                validate_with_analysis_context(context).is_err(),
                "{key} count"
            );
        }
    }

    #[test]
    fn analysis_context_rejects_oversized_warnings_and_unknown_keys() {
        let too_many: Vec<String> = (0..=MAX_ANALYSIS_WARNINGS)
            .map(|index| format!("warning {index}"))
            .collect();
        let mut context = valid_analysis_context();
        context["warnings"] = serde_json::json!(too_many);
        assert!(validate_with_analysis_context(context).is_err());

        let long = "x".repeat(MAX_ANALYSIS_WARNING_LENGTH + 1);
        let mut context = valid_analysis_context();
        context["warnings"] = serde_json::json!([long]);
        assert!(validate_with_analysis_context(context).is_err());

        for warning in [serde_json::json!(["bad\nwarning"]), serde_json::json!([7])] {
            let mut context = valid_analysis_context();
            context["warnings"] = warning;
            assert!(validate_with_analysis_context(context).is_err());
        }

        let mut context = valid_analysis_context();
        context["unexpected"] = serde_json::json!(1);
        let error = validate_with_analysis_context(context).unwrap_err();
        assert!(
            error
                .details
                .iter()
                .any(|detail| detail.contains("body.analysis_context.unexpected: extra_forbidden")),
            "{:?}",
            error.details
        );

        let mut context = valid_analysis_context();
        context["design_id"] = serde_json::json!("not-a-design-id");
        assert!(validate_with_analysis_context(context).is_err());

        let mut context = valid_analysis_context();
        context["solver"] = serde_json::json!("bad\tsolver");
        assert!(validate_with_analysis_context(context).is_err());

        assert!(validate_with_analysis_context(serde_json::json!("nope")).is_err());
    }

    fn validate_with_datasheet(datasheet: Value) -> Result<ChatRequest, FlatError> {
        let map = serde_json::json!({
            "provider": "local",
            "prompt": "mount the bearing",
            "datasheet_context": datasheet,
        });
        validate_chat(map.as_object().unwrap())
    }

    #[test]
    fn datasheet_context_accepts_and_trims_the_wire_contract() {
        let request = validate_with_datasheet(serde_json::json!({
            "filename": " skf-6204.pdf ",
            "page_count": 2,
            "specs": [" Bore diameter d = 20 mm ", "Width B = 14 mm"],
            "excerpt": "Bore diameter d = 20 mm\nWidth B = 14 mm"
        }))
        .unwrap();
        let context = request.datasheet_context.expect("datasheet context");
        assert_eq!(context.filename, "skf-6204.pdf");
        assert_eq!(context.page_count, Some(2));
        assert_eq!(
            context.specs,
            vec![
                "Bore diameter d = 20 mm".to_owned(),
                "Width B = 14 mm".to_owned(),
            ]
        );
        assert_eq!(
            context.excerpt.as_deref(),
            Some("Bore diameter d = 20 mm\nWidth B = 14 mm")
        );

        let minimal = validate_with_datasheet(serde_json::json!({
            "filename": "datasheet.pdf",
            "page_count": null,
            "specs": null,
            "excerpt": null
        }))
        .unwrap()
        .datasheet_context
        .expect("minimal datasheet context");
        assert_eq!(minimal.page_count, None);
        assert!(minimal.specs.is_empty());
        assert_eq!(minimal.excerpt, None);
    }

    #[test]
    fn datasheet_context_rejects_oversized_or_unsafe_values() {
        for filename in [
            serde_json::json!(""),
            serde_json::json!("x".repeat(MAX_DATASHEET_FILENAME_LENGTH + 1)),
            serde_json::json!("bad\nname.pdf"),
            serde_json::json!("bad\0name.pdf"),
            serde_json::json!(7),
        ] {
            assert!(
                validate_with_datasheet(serde_json::json!({
                    "filename": filename,
                    "specs": []
                }))
                .is_err(),
                "filename {filename:?}"
            );
        }
        assert!(
            validate_with_datasheet(serde_json::json!({
                "specs": []
            }))
            .is_err()
        );

        for page_count in [
            serde_json::json!(-1),
            serde_json::json!(1.5),
            serde_json::json!(MAX_DATASHEET_PAGE_COUNT + 1),
            serde_json::json!("2"),
        ] {
            assert!(
                validate_with_datasheet(serde_json::json!({
                    "filename": "a.pdf",
                    "page_count": page_count
                }))
                .is_err(),
                "page_count {page_count:?}"
            );
        }
        assert!(
            validate_with_datasheet(serde_json::json!({
                "filename": "a.pdf",
                "page_count": MAX_DATASHEET_PAGE_COUNT
            }))
            .is_ok()
        );

        let too_many: Vec<String> = (0..=MAX_DATASHEET_SPECS)
            .map(|index| format!("spec {index} mm"))
            .collect();
        assert!(
            validate_with_datasheet(serde_json::json!({
                "filename": "a.pdf",
                "specs": too_many
            }))
            .is_err()
        );
        assert!(
            validate_with_datasheet(serde_json::json!({
                "filename": "a.pdf",
                "specs": ["x".repeat(MAX_DATASHEET_SPEC_LENGTH + 1)]
            }))
            .is_err()
        );
        for specs in [
            serde_json::json!(["bad\nspec"]),
            serde_json::json!([7]),
            serde_json::json!("not a list"),
        ] {
            assert!(
                validate_with_datasheet(serde_json::json!({
                    "filename": "a.pdf",
                    "specs": specs
                }))
                .is_err(),
                "specs {specs:?}"
            );
        }

        assert!(
            validate_with_datasheet(serde_json::json!({
                "filename": "a.pdf",
                "excerpt": "x".repeat(MAX_DATASHEET_EXCERPT_LENGTH + 1)
            }))
            .is_err()
        );
        for excerpt in [
            serde_json::json!("bad\ttab"),
            serde_json::json!("bad\r\nline"),
            serde_json::json!(7),
        ] {
            assert!(
                validate_with_datasheet(serde_json::json!({
                    "filename": "a.pdf",
                    "excerpt": excerpt
                }))
                .is_err(),
                "excerpt {excerpt:?}"
            );
        }

        let error = validate_with_datasheet(serde_json::json!({
            "filename": "a.pdf",
            "unexpected": 1
        }))
        .unwrap_err();
        assert!(
            error.details.iter().any(|detail| detail
                == "body.datasheet_context.unexpected: extra_forbidden: Extra inputs are not permitted"),
            "{:?}",
            error.details
        );
        assert!(
            validate_with_datasheet(serde_json::json!("not an object")).is_err()
        );
        assert!(
            validate_chat(
                serde_json::json!({
                    "provider": "local",
                    "prompt": "x",
                    "datasheet_context": null
                })
                .as_object()
                .unwrap()
            )
            .unwrap()
            .datasheet_context
            .is_none()
        );
    }

    fn valid_silhouette_context() -> Value {
        serde_json::json!({
            "filename": "  thar-side.png  ",
            "plane": " XZ ",
            "width_mm": 4428.0,
            "height_mm": 1923.0,
            "points": [[0, 0], [4428, 0], [4428, 1200], [3000, 1923], [0, 1500]]
        })
    }

    fn validate_with_silhouette(context: Value) -> Result<ChatRequest, FlatError> {
        let mut body = map(r#"{"provider":"local","prompt":"x"}"#);
        body.insert("silhouette_context".to_owned(), context);
        validate_chat(&body)
    }

    #[test]
    fn silhouette_context_is_optional_and_parsed_strictly() {
        let default = validate_chat(&map(r#"{"provider":"local","prompt":"x"}"#)).unwrap();
        assert!(default.silhouette_context.is_none());
        let null = validate_with_silhouette(Value::Null).unwrap();
        assert!(null.silhouette_context.is_none());

        let request = validate_with_silhouette(valid_silhouette_context()).unwrap();
        let context = request.silhouette_context.expect("silhouette context");
        assert_eq!(context.filename, "thar-side.png");
        assert_eq!(context.plane, "XZ");
        assert_eq!(context.width_mm, 4428.0);
        assert_eq!(context.height_mm, 1923.0);
        assert_eq!(
            context.points,
            vec![
                [0.0, 0.0],
                [4428.0, 0.0],
                [4428.0, 1200.0],
                [3000.0, 1923.0],
                [0.0, 1500.0],
            ]
        );

        for plane in ["XY", "XZ", "YZ"] {
            let mut context = valid_silhouette_context();
            context["plane"] = serde_json::json!(plane);
            assert!(validate_with_silhouette(context).is_ok(), "plane {plane}");
        }
        let mut triangle = valid_silhouette_context();
        triangle["points"] = serde_json::json!([[0, 0], [10, 0], [0, 10]]);
        assert!(validate_with_silhouette(triangle).is_ok());
        let mut max_points = valid_silhouette_context();
        max_points["points"] = serde_json::json!(
            (0..MAX_SILHOUETTE_POINTS)
                .map(|index| {
                    let angle = 2.0 * std::f64::consts::PI * index as f64
                        / MAX_SILHOUETTE_POINTS as f64;
                    serde_json::json!([50.0 * angle.cos(), 50.0 * angle.sin()])
                })
                .collect::<Vec<_>>()
        );
        assert!(validate_with_silhouette(max_points).is_ok());
    }

    #[test]
    fn silhouette_context_rejects_invalid_fields_and_polygons() {
        for patch in [
            serde_json::json!({"filename": ""}),
            serde_json::json!({"filename": "x".repeat(MAX_SILHOUETTE_FILENAME_LENGTH + 1)}),
            serde_json::json!({"filename": "bad\nname"}),
            serde_json::json!({"filename": "bad\tname"}),
            serde_json::json!({"filename": 7}),
            serde_json::json!({"plane": "xz"}),
            serde_json::json!({"plane": "AB"}),
            serde_json::json!({"plane": null}),
            serde_json::json!({"width_mm": 0.0}),
            serde_json::json!({"width_mm": 0.05}),
            serde_json::json!({"width_mm": 5000.1}),
            serde_json::json!({"width_mm": "wide"}),
            serde_json::json!({"height_mm": -1.0}),
            serde_json::json!({"height_mm": MAX_SILHOUETTE_DIMENSION_MM + 0.1}),
            serde_json::json!({"height_mm": null}),
        ] {
            let mut context = valid_silhouette_context();
            for (key, value) in patch.as_object().unwrap() {
                context[key] = value.clone();
            }
            assert!(
                validate_with_silhouette(context).is_err(),
                "patch {patch}"
            );
        }

        let too_many_points: Vec<[f64; 2]> = (0..=MAX_SILHOUETTE_POINTS)
            .map(|index| {
                let angle = 2.0 * std::f64::consts::PI * index as f64
                    / (MAX_SILHOUETTE_POINTS + 1) as f64;
                [50.0 * angle.cos(), 50.0 * angle.sin()]
            })
            .collect();
        for points in [
            serde_json::json!([[0, 0], [10, 0]]),
            serde_json::to_value(&too_many_points).unwrap(),
            serde_json::json!([[0, 0], [5000.0, 0], [5000.1, 10]]),
            serde_json::json!([[0, 0], [10, "0"], [10, 10]]),
            serde_json::json!([[0, 0], [10], [10, 10]]),
            serde_json::json!("not a list"),
            serde_json::json!([[0, 0], [0, 0], [10, 10]]),
            serde_json::json!([[0, 0], [10, 0], [0, 0]]),
            serde_json::json!([[0, 0], [10, 0], [20, 0]]),
        ] {
            let mut context = valid_silhouette_context();
            context["points"] = points;
            assert!(
                validate_with_silhouette(context.clone()).is_err(),
                "points {:?}",
                context["points"]
            );
        }

        // A sub-0.001 mm^2 sliver encloses no real area.
        let mut sliver = valid_silhouette_context();
        sliver["points"] = serde_json::json!([[0, 0], [0.02, 0], [0, 0.02]]);
        assert!(validate_with_silhouette(sliver).is_err());

        // Two vertices closer than 0.001 mm on both axes repeat a point.
        let mut repeated = valid_silhouette_context();
        repeated["points"] = serde_json::json!([[0, 0], [0.0005, 0.0005], [10, 0], [0, 10]]);
        assert!(validate_with_silhouette(repeated).is_err());

        let mut extra = valid_silhouette_context();
        extra["unexpected"] = serde_json::json!(1);
        let error = validate_with_silhouette(extra).unwrap_err();
        assert!(
            error.details.iter().any(|detail| detail
                == "body.silhouette_context.unexpected: extra_forbidden: Extra inputs are not permitted"),
            "{:?}",
            error.details
        );
        assert!(validate_with_silhouette(serde_json::json!("not an object")).is_err());
    }
}
