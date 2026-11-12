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

/// A validated chat request.
#[derive(Debug)]
pub struct ChatRequest {
    pub provider: ProviderId,
    pub model: Option<String>,
    pub prompt: String,
    pub allow_remote: bool,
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
            "conversation_id",
            "cad_provider",
            "base_design_id",
            "focus",
            "parts",
            "retry_parts",
            "history",
            "reasoning",
        ],
        &mut errors,
    );
    match (provider, prompt, errors.finish()) {
        (Some(provider), Some(prompt), None) => Ok(ChatRequest {
            provider,
            model,
            prompt,
            allow_remote,
            reasoning,
            conversation_id,
            cad_provider,
            base_design_id,
            focus,
            parts,
            retry_parts,
            history,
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
}
