//! CPython `json.loads` projection for `studio-settings.json`.
//!
//! The store must accept exactly the documents CPython accepts. Two of them
//! are outside the reach of the reviewed parsers already used by this crate:
//! `serde_json` rejects an escaped lone surrogate, and the strict `dawn-cad-json`
//! parser rejects duplicate object keys. A Python-accepted settings file can
//! contain both at once (for example two `keys` members plus an unrelated
//! `"\ud800"` value), and neither parser sees the keys map at all, so the
//! store silently loses valid credentials and a later unrelated write can
//! persist that loss.
//!
//! This module implements the narrow CPython-compatible walk the settings
//! store needs, without touching the reviewed strict parser:
//!
//! * the strict JSON grammar evaluated iteratively (no parser depth limit of
//!   its own; CPython's own process-dependent scanner stack is the only
//!   accepted-depth boundary),
//! * CPython's `NaN`, `Infinity` and `-Infinity` constants and number tokens
//!   of any magnitude,
//! * duplicate object keys with Python's last-wins semantics, with keys and
//!   string values decoded to code points so escaped lone surrogates survive
//!   byte-for-byte,
//! * CPython's default 4,300-digit integer conversion limit, reported in scan
//!   order. That failure is a `ValueError` the source does not catch: reads
//!   become the sanitized 500, and a settings write refuses with a 422 that
//!   carries the exact CPython message.
//!
//! The projection is the **last** `keys` member of the root object (or the
//! legacy `api_keys` member when `keys` is absent), the **last** string value
//! of each supported provider, and the **last** `provider_options` object with
//! its known provider/option values. Everything else is validated and
//! ignored, so an old file that still names a removed CLI provider keeps
//! working.

use std::collections::BTreeMap;

use dawn_cad_json::JsonText;

use crate::providers::registry::{self, SUPPORTED_CREDENTIAL_PROVIDERS};

/// CPython's `sys.int_info.default_max_str_digits`: the source never changes
/// it, so an integer literal with more digits raises `ValueError`.
pub const INTEGER_DIGIT_LIMIT: usize = 4_300;

/// The settings projection the store consumes.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct SettingsProjection {
    /// Per supported provider: the last decoded `keys`/`api_keys` value.
    /// `None` means the last member for that provider was not a string.
    pub keys: BTreeMap<&'static str, Option<JsonText>>,
    /// Per supported provider and option: the last decoded value. `None`
    /// means the last member was not a string (a `null` clears it).
    pub options: BTreeMap<&'static str, BTreeMap<&'static str, Option<JsonText>>>,
}

/// Result of the CPython-compatible settings walk.
pub enum SettingsDocument {
    /// `json.loads` succeeded and the projection was produced.
    Parsed(SettingsProjection),
    /// `json.loads` raised `JSONDecodeError`; the source treats the file as
    /// `{}`.
    Malformed,
    /// `json.loads` raised the integer conversion `ValueError`; the contained
    /// text is the exact CPython message.
    IntegerLimit(String),
}

/// The exact CPython 3.14 `ValueError` text for an over-long integer.
#[must_use]
pub fn integer_limit_message(digits: usize) -> String {
    format!(
        "Exceeds the limit ({INTEGER_DIGIT_LIMIT} digits) for integer string conversion: \
         value has {digits} digits; use sys.set_int_max_str_digits() to increase the limit"
    )
}

/// Parse a settings document with CPython `json.loads` semantics.
#[must_use]
pub fn parse_settings_document(text: &str) -> SettingsDocument {
    let mut parser = Parser {
        text,
        bytes: text.as_bytes(),
        position: 0,
    };
    match parser.parse_document() {
        Ok(projection) => projection,
        Err(SettingsParseError::Malformed) => SettingsDocument::Malformed,
        Err(SettingsParseError::IntegerLimit(message)) => SettingsDocument::IntegerLimit(message),
    }
}

/// An internal failure; converted to [`SettingsDocument`] by the entry point.
enum SettingsParseError {
    Malformed,
    IntegerLimit(String),
}

/// The last value of one key map (`keys` or the legacy `api_keys`).
#[derive(Default)]
enum LastKeyMap {
    /// No root member of this name was seen.
    #[default]
    Unseen,
    /// The last member was not an object.
    NotObject,
    /// The last member was an object; each entry is the last value for a
    /// supported provider (`None` when it was not a string).
    Object(BTreeMap<&'static str, Option<JsonText>>),
}

/// The last `provider_options` value of the root object.
#[derive(Default)]
enum LastOptionsMap {
    #[default]
    Unseen,
    NotObject,
    Object(BTreeMap<&'static str, BTreeMap<&'static str, Option<JsonText>>>),
}

/// The root members the projection keeps.
#[derive(Default)]
struct RootState {
    api_keys: LastKeyMap,
    keys: LastKeyMap,
    provider_options: LastOptionsMap,
}

/// A completed value, only as detailed as the projection needs.
enum ValueSummary {
    /// A string value (needed for provider candidates).
    Text(JsonText),
    /// A closed key map object.
    KeyMap(BTreeMap<&'static str, Option<JsonText>>),
    /// A closed `provider_options` object.
    OptionsMap(BTreeMap<&'static str, BTreeMap<&'static str, Option<JsonText>>>),
    /// A closed per-provider option object.
    OptionMap(BTreeMap<String, Option<JsonText>>),
    /// A closed root object.
    Root(RootState),
    /// Any other value (scalar, array or unrelated object).
    Other,
}

/// Which object a frame belongs to.
#[derive(Default)]
enum ObjectKind {
    /// The top-level object.
    Root,
    /// The object value of the root's `keys`/`api_keys` member.
    KeyMap,
    /// The object value of the root's `provider_options` member.
    ProviderOptions,
    /// The object value of one provider inside `provider_options`.
    ProviderOption,
    /// Any other object.
    #[default]
    Other,
}

/// One open object.
#[derive(Default)]
struct ObjectFrame {
    kind: ObjectKind,
    /// The decoded key whose value is currently being parsed.
    key: Option<JsonText>,
    /// Key-map entries (only meaningful for [`ObjectKind::KeyMap`]).
    entries: BTreeMap<&'static str, Option<JsonText>>,
    /// Provider option maps (only meaningful for [`ObjectKind::ProviderOptions`]).
    options: BTreeMap<&'static str, BTreeMap<&'static str, Option<JsonText>>>,
    /// Option entries (only meaningful for [`ObjectKind::ProviderOption`]).
    option_entries: BTreeMap<String, Option<JsonText>>,
    /// Root members (only meaningful for [`ObjectKind::Root`]).
    root: RootState,
}

/// One open container.
enum Frame {
    Array,
    Object(ObjectFrame),
}

/// What to do after a completed value has been attached to its parent frame.
enum Attach {
    /// The frame continues; the caller parses the next value.
    NextValue,
    /// The frame's closing token was consumed.
    Close,
}

struct Parser<'a> {
    text: &'a str,
    bytes: &'a [u8],
    position: usize,
}

impl Parser<'_> {
    fn parse_document(&mut self) -> Result<SettingsDocument, SettingsParseError> {
        self.skip_whitespace();
        let mut frames: Vec<Frame> = Vec::new();
        let mut current: Option<ValueSummary> = None;

        loop {
            if current.is_none() {
                self.skip_whitespace();
                match self.peek() {
                    Some(b'{') => {
                        self.position += 1;
                        self.skip_whitespace();
                        let kind = object_kind(&frames);
                        if self.peek() == Some(b'}') {
                            self.position += 1;
                            current = Some(closed_object(ObjectFrame {
                                kind,
                                ..ObjectFrame::default()
                            }));
                        } else {
                            let key = self.parse_string()?;
                            self.skip_whitespace();
                            self.expect_byte(b':')?;
                            frames.push(Frame::Object(ObjectFrame {
                                kind,
                                key: Some(key),
                                ..ObjectFrame::default()
                            }));
                            continue;
                        }
                    }
                    Some(b'[') => {
                        self.position += 1;
                        self.skip_whitespace();
                        if self.peek() == Some(b']') {
                            self.position += 1;
                            current = Some(ValueSummary::Other);
                        } else {
                            frames.push(Frame::Array);
                            continue;
                        }
                    }
                    _ => current = Some(self.parse_scalar()?),
                }
            }

            // A completed value is attached to its parent. Closing a container
            // produces the parent's next completed value.
            let mut attach = true;
            while attach {
                let Some(frame) = frames.last_mut() else {
                    self.skip_whitespace();
                    if self.position != self.bytes.len() {
                        return Err(SettingsParseError::Malformed);
                    }
                    let summary = current.take().ok_or(SettingsParseError::Malformed)?;
                    let root = match summary {
                        ValueSummary::Root(root) => root,
                        _ => RootState::default(),
                    };
                    return Ok(SettingsDocument::Parsed(finalize(root)));
                };

                let action = match frame {
                    Frame::Array => {
                        self.skip_whitespace();
                        match self.peek() {
                            Some(b',') => {
                                self.position += 1;
                                current = None;
                                Attach::NextValue
                            }
                            Some(b']') => {
                                self.position += 1;
                                Attach::Close
                            }
                            _ => return Err(SettingsParseError::Malformed),
                        }
                    }
                    Frame::Object(object) => {
                        let pending = object.key.take().ok_or(SettingsParseError::Malformed)?;
                        let value = current.take().ok_or(SettingsParseError::Malformed)?;
                        match object.kind {
                            ObjectKind::Root => {
                                if matches_ascii(&pending, "api_keys") {
                                    object.root.api_keys = match value {
                                        ValueSummary::KeyMap(map) => LastKeyMap::Object(map),
                                        _ => LastKeyMap::NotObject,
                                    };
                                } else if matches_ascii(&pending, "keys") {
                                    object.root.keys = match value {
                                        ValueSummary::KeyMap(map) => LastKeyMap::Object(map),
                                        _ => LastKeyMap::NotObject,
                                    };
                                } else if matches_ascii(&pending, "provider_options") {
                                    object.root.provider_options = match value {
                                        ValueSummary::OptionsMap(map) => {
                                            LastOptionsMap::Object(map)
                                        }
                                        _ => LastOptionsMap::NotObject,
                                    };
                                }
                            }
                            ObjectKind::KeyMap => {
                                if let Some(name) = provider_name(&pending) {
                                    let candidate = match value {
                                        ValueSummary::Text(text) => Some(text),
                                        _ => None,
                                    };
                                    object.entries.insert(name, candidate);
                                }
                            }
                            ObjectKind::ProviderOptions => {
                                if let Some(provider) = option_provider(&pending) {
                                    if let ValueSummary::OptionMap(map) = value {
                                        object
                                            .options
                                            .insert(provider, filter_options(provider, map));
                                    }
                                }
                            }
                            ObjectKind::ProviderOption => {
                                let candidate = match value {
                                    ValueSummary::Text(text) => Some(text),
                                    _ => None,
                                };
                                object
                                    .option_entries
                                    .insert(pending.to_string_lossy(), candidate);
                            }
                            ObjectKind::Other => {}
                        }
                        self.skip_whitespace();
                        match self.peek() {
                            Some(b',') => {
                                self.position += 1;
                                self.skip_whitespace();
                                let next = self.parse_string()?;
                                self.skip_whitespace();
                                self.expect_byte(b':')?;
                                object.key = Some(next);
                                current = None;
                                Attach::NextValue
                            }
                            Some(b'}') => {
                                self.position += 1;
                                Attach::Close
                            }
                            _ => return Err(SettingsParseError::Malformed),
                        }
                    }
                };

                match action {
                    Attach::NextValue => attach = false,
                    Attach::Close => {
                        let frame = frames.pop().expect("an open frame was matched");
                        current = Some(match frame {
                            Frame::Array => ValueSummary::Other,
                            Frame::Object(object) => closed_object(object),
                        });
                    }
                }
            }
        }
    }

    /// Parse one scalar value: string, literal, constant or number.
    fn parse_scalar(&mut self) -> Result<ValueSummary, SettingsParseError> {
        match self.peek() {
            Some(b'"') => Ok(ValueSummary::Text(self.parse_string()?)),
            Some(b't') => {
                self.expect_literal(b"true")?;
                Ok(ValueSummary::Other)
            }
            Some(b'f') => {
                self.expect_literal(b"false")?;
                Ok(ValueSummary::Other)
            }
            Some(b'n') => {
                self.expect_literal(b"null")?;
                Ok(ValueSummary::Other)
            }
            // CPython's `json` accepts these non-standard constants by
            // default (`parse_constant`). Their value is never a provider
            // string, so only the token has to be recognized; the following
            // attach step requires a delimiter.
            Some(b'N') => {
                self.expect_literal(b"NaN")?;
                Ok(ValueSummary::Other)
            }
            Some(b'I') => {
                self.expect_literal(b"Infinity")?;
                Ok(ValueSummary::Other)
            }
            Some(b'-') => {
                if self.remaining().starts_with(b"-Infinity") {
                    self.position += "-Infinity".len();
                    Ok(ValueSummary::Other)
                } else {
                    // `-NaN` and similar are not accepted by CPython.
                    self.parse_number()
                }
            }
            Some(b'0'..=b'9') => self.parse_number(),
            _ => Err(SettingsParseError::Malformed),
        }
    }

    /// Parse and validate one number token, enforcing CPython's integer digit
    /// limit at the moment the token completes (Python's scan order).
    fn parse_number(&mut self) -> Result<ValueSummary, SettingsParseError> {
        if self.peek() == Some(b'-') {
            self.position += 1;
        }
        let integer_start = self.position;
        match self.peek() {
            Some(b'0') => self.position += 1,
            Some(b'1'..=b'9') => {
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.position += 1;
                }
            }
            _ => return Err(SettingsParseError::Malformed),
        }
        let mut is_float = false;
        if self.peek() == Some(b'.') {
            is_float = true;
            self.position += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(SettingsParseError::Malformed);
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.position += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            is_float = true;
            self.position += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.position += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(SettingsParseError::Malformed);
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.position += 1;
            }
        }
        if !is_float {
            let digits = self.position - integer_start;
            if digits > INTEGER_DIGIT_LIMIT {
                return Err(SettingsParseError::IntegerLimit(integer_limit_message(
                    digits,
                )));
            }
        }
        Ok(ValueSummary::Other)
    }

    /// Parse one JSON string into code points, combining a `\u` surrogate pair
    /// exactly like CPython and keeping a lone surrogate escape as a lone code
    /// point.
    fn parse_string(&mut self) -> Result<JsonText, SettingsParseError> {
        if self.peek() != Some(b'"') {
            return Err(SettingsParseError::Malformed);
        }
        self.position += 1;
        let mut points: Vec<u32> = Vec::new();
        loop {
            let byte = self.peek().ok_or(SettingsParseError::Malformed)?;
            match byte {
                b'"' => {
                    self.position += 1;
                    return JsonText::from_code_points(points)
                        .map_err(|_| SettingsParseError::Malformed);
                }
                b'\\' => {
                    self.position += 1;
                    let escape = self.peek().ok_or(SettingsParseError::Malformed)?;
                    self.position += 1;
                    match escape {
                        b'"' => points.push(0x22),
                        b'\\' => points.push(0x5C),
                        b'/' => points.push(0x2F),
                        b'b' => points.push(0x08),
                        b'f' => points.push(0x0C),
                        b'n' => points.push(0x0A),
                        b'r' => points.push(0x0D),
                        b't' => points.push(0x09),
                        b'u' => {
                            let first = self.parse_hex4()?;
                            if (0xD800..=0xDBFF).contains(&first)
                                && self.remaining().starts_with(b"\\u")
                            {
                                let saved = self.position;
                                self.position += 2;
                                if let Ok(second) = self.parse_hex4()
                                    && (0xDC00..=0xDFFF).contains(&second)
                                {
                                    let combined =
                                        0x1_0000 + ((first - 0xD800) << 10) + (second - 0xDC00);
                                    points.push(combined);
                                    continue;
                                }
                                // Not a valid pair: CPython keeps the lone
                                // high surrogate and decodes the following
                                // escape separately.
                                self.position = saved;
                            }
                            points.push(first);
                        }
                        _ => return Err(SettingsParseError::Malformed),
                    }
                }
                0x00..=0x1F => return Err(SettingsParseError::Malformed),
                _ => {
                    let character = self.text[self.position..]
                        .chars()
                        .next()
                        .ok_or(SettingsParseError::Malformed)?;
                    points.push(u32::from(character));
                    self.position += character.len_utf8();
                }
            }
        }
    }

    /// Read exactly four hexadecimal digits.
    fn parse_hex4(&mut self) -> Result<u32, SettingsParseError> {
        let digits = self
            .bytes
            .get(self.position..self.position + 4)
            .ok_or(SettingsParseError::Malformed)?;
        let mut value = 0u32;
        for byte in digits {
            let digit = match byte {
                b'0'..=b'9' => u32::from(byte - b'0'),
                b'a'..=b'f' => u32::from(byte - b'a') + 10,
                b'A'..=b'F' => u32::from(byte - b'A') + 10,
                _ => return Err(SettingsParseError::Malformed),
            };
            value = value * 16 + digit;
        }
        self.position += 4;
        Ok(value)
    }

    fn expect_literal(&mut self, literal: &[u8]) -> Result<(), SettingsParseError> {
        if self.remaining().starts_with(literal) {
            self.position += literal.len();
            Ok(())
        } else {
            Err(SettingsParseError::Malformed)
        }
    }

    fn expect_byte(&mut self, byte: u8) -> Result<(), SettingsParseError> {
        if self.peek() == Some(byte) {
            self.position += 1;
            Ok(())
        } else {
            Err(SettingsParseError::Malformed)
        }
    }

    fn skip_whitespace(&mut self) {
        // CPython's json scanner accepts exactly these four whitespace bytes.
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.position += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.position).copied()
    }

    fn remaining(&self) -> &[u8] {
        &self.bytes[self.position..]
    }
}

/// The kind of an object opened at the current value position.
fn object_kind(frames: &[Frame]) -> ObjectKind {
    let Some(Frame::Object(parent)) = frames.last() else {
        return match frames.last() {
            None => ObjectKind::Root,
            _ => ObjectKind::Other,
        };
    };
    let Some(key) = parent.key.as_ref() else {
        return ObjectKind::Other;
    };
    match parent.kind {
        ObjectKind::Root if matches_ascii(key, "api_keys") || matches_ascii(key, "keys") => {
            ObjectKind::KeyMap
        }
        ObjectKind::Root if matches_ascii(key, "provider_options") => ObjectKind::ProviderOptions,
        ObjectKind::ProviderOptions if option_provider(key).is_some() => ObjectKind::ProviderOption,
        _ => ObjectKind::Other,
    }
}

/// The summary a closing object contributes to its parent.
fn closed_object(object: ObjectFrame) -> ValueSummary {
    match object.kind {
        ObjectKind::Root => ValueSummary::Root(object.root),
        ObjectKind::KeyMap => ValueSummary::KeyMap(object.entries),
        ObjectKind::ProviderOptions => ValueSummary::OptionsMap(object.options),
        ObjectKind::ProviderOption => ValueSummary::OptionMap(object.option_entries),
        ObjectKind::Other => ValueSummary::Other,
    }
}

/// Reduce the root members to the projection the store consumes.
fn finalize(root: RootState) -> SettingsProjection {
    let mut keys = BTreeMap::new();
    for provider in SUPPORTED_CREDENTIAL_PROVIDERS.iter().copied() {
        let candidate =
            possible_key(&root.keys, provider).or_else(|| possible_key(&root.api_keys, provider));
        if let Some(candidate) = candidate {
            keys.insert(provider, candidate);
        }
    }
    let options = match root.provider_options {
        LastOptionsMap::Object(mut map) => {
            map.retain(|provider, values| {
                registry::spec(provider)
                    .is_some_and(|spec| !spec.options.is_empty() && !values.is_empty())
            });
            map
        }
        _ => BTreeMap::new(),
    };
    SettingsProjection { keys, options }
}

/// One provider's last key-map value: absent when the provider was not seen,
/// `None` when its last value was not a string, `Some` for a string.
fn possible_key(map: &LastKeyMap, provider: &str) -> Option<Option<JsonText>> {
    let LastKeyMap::Object(entries) = map else {
        return None;
    };
    entries.get(provider).cloned()
}

/// Reduce one provider's option object to its declared options.
fn filter_options(
    provider: &'static str,
    map: BTreeMap<String, Option<JsonText>>,
) -> BTreeMap<&'static str, Option<JsonText>> {
    let Some(spec) = registry::spec(provider) else {
        return BTreeMap::new();
    };
    map.into_iter()
        .filter_map(|(name, value)| {
            spec.options
                .iter()
                .find(|option| option.name == name)
                .map(|option| (option.name, value))
        })
        .collect()
}

/// Whether decoded text equals an ASCII literal, code point for code point.
fn matches_ascii(text: &JsonText, expected: &str) -> bool {
    text.code_points()
        .iter()
        .copied()
        .eq(expected.chars().map(u32::from))
}

/// The supported provider a decoded object key names, if any.
fn provider_name(key: &JsonText) -> Option<&'static str> {
    SUPPORTED_CREDENTIAL_PROVIDERS
        .iter()
        .copied()
        .find(|name| matches_ascii(key, name))
}

/// The provider id of a decoded `provider_options` key, if it is known.
fn option_provider(key: &JsonText) -> Option<&'static str> {
    registry::PROVIDERS
        .iter()
        .find(|spec| !spec.options.is_empty() && matches_ascii(key, spec.id))
        .map(|spec| spec.id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn projection(text: &str) -> Result<SettingsProjection, ()> {
        match parse_settings_document(text) {
            SettingsDocument::Parsed(projection) => Ok(projection),
            SettingsDocument::Malformed => Err(()),
            SettingsDocument::IntegerLimit(message) => panic!("unexpected ValueError: {message}"),
        }
    }

    fn keys(text: &str) -> Vec<String> {
        let projection = projection(text).expect("a Python-accepted document");
        projection
            .keys
            .into_iter()
            .filter_map(|(provider, value)| {
                value.map(|value| format!("{provider}={}", value.to_string_lossy()))
            })
            .collect()
    }

    #[test]
    fn last_wins_duplicates_at_root_and_nested_level() {
        assert_eq!(
            keys(r#"{"keys":{},"keys":{"openai":"sk-last"}}"#),
            ["openai=sk-last"]
        );
        assert_eq!(
            keys(r#"{"keys":{"openai":"sk-first"},"keys":{"openai":"sk-second"}}"#),
            ["openai=sk-second"]
        );
        assert_eq!(
            keys(r#"{"keys":{"openai":"sk-first","openai":"sk-second"}}"#),
            ["openai=sk-second"]
        );
        assert_eq!(
            keys(r#"{"keys":{"openai":"sk-a","openai":5}}"#),
            Vec::<String>::new()
        );
        assert_eq!(
            keys(r#"{"keys":{"openai":5,"openai":"sk-a"}}"#),
            ["openai=sk-a"]
        );
        assert_eq!(
            keys(r#"{"keys":{"openai":"sk-a"},"keys":[]}"#),
            Vec::<String>::new()
        );
    }

    #[test]
    fn the_legacy_api_keys_member_still_reads_and_keys_wins_per_provider() {
        assert_eq!(
            keys(r#"{"api_keys":{"openai":"sk-old","openrouter":"sk-or"}}"#),
            ["openai=sk-old", "openrouter=sk-or"]
        );
        assert_eq!(
            keys(r#"{"api_keys":{"openai":"sk-old"},"keys":{"openai":"sk-new"}}"#),
            ["openai=sk-new"]
        );
        assert_eq!(
            keys(r#"{"api_keys":{"openai":"sk-old"},"keys":{"openrouter":"sk-or"}}"#),
            ["openai=sk-old", "openrouter=sk-or"]
        );
    }

    #[test]
    fn provider_options_are_projected_for_known_providers_and_options() {
        let projection = projection(
            r#"{"provider_options":{"bedrock":{"region":"eu-central-1","nope":"x"},"ollama":{"base_url":"http://127.0.0.1:11434"},"unknown":{"x":"y"}}}"#,
        )
        .unwrap();
        assert_eq!(
            projection.options["bedrock"]["region"]
                .as_ref()
                .unwrap()
                .to_string_lossy(),
            "eu-central-1"
        );
        assert!(!projection.options["bedrock"].contains_key("nope"));
        assert!(!projection.options.contains_key("unknown"));
        assert_eq!(
            projection.options["ollama"]["base_url"]
                .as_ref()
                .unwrap()
                .to_string_lossy(),
            "http://127.0.0.1:11434"
        );
    }

    #[test]
    fn escaped_surrogates_survive_fields_and_values() {
        let parsed =
            keys(r#"{"keys":{},"keys":{"openai":"synthetic-review-key"},"unused":"\ud800"}"#);
        assert_eq!(parsed, ["openai=synthetic-review-key"]);

        match parse_settings_document(r#"{"keys":{"openai":"sk-\ud800"}}"#) {
            SettingsDocument::Parsed(projection) => {
                let value = projection.keys["openai"]
                    .as_ref()
                    .expect("openai candidate");
                assert_eq!(value.code_points(), &[0x73, 0x6B, 0x2D, 0xD800]);
            }
            _ => panic!("the document is accepted by CPython"),
        }

        assert_eq!(
            keys(r#"{"keys":{"openai":"sk-\ud83d\ude00"}}"#),
            ["openai=sk-😀"]
        );
    }

    #[test]
    fn nonfinite_constants_and_huge_numbers_are_values() {
        assert_eq!(
            keys(r#"{"keys":{"openai":"sk-a"},"v":NaN,"w":[Infinity,-Infinity]}"#),
            ["openai=sk-a"]
        );
        assert_eq!(
            keys(r#"{"keys":{"openai":"sk-a"},"v":1e999}"#),
            ["openai=sk-a"]
        );
    }

    #[test]
    fn integer_digit_limit_matches_cpython_scan_order() {
        let big = "9".repeat(4_301);
        let document = format!(r#"{{"keys":{{"openai":"sk-x"}},"unused":{big}}}"#);
        match parse_settings_document(&document) {
            SettingsDocument::IntegerLimit(message) => assert_eq!(
                message,
                "Exceeds the limit (4300 digits) for integer string conversion: value has 4301 digits; use sys.set_int_max_str_digits() to increase the limit"
            ),
            _ => panic!("CPython raises ValueError for the integer literal"),
        }

        let at_limit = format!(
            r#"{{"unused":{},"keys":{{"openai":"sk-x"}}}}"#,
            "9".repeat(4_300)
        );
        assert_eq!(keys(&at_limit), ["openai=sk-x"]);
    }

    #[test]
    fn malformed_documents_are_rejected_like_cpython() {
        for document in [
            "",
            "not json",
            "{",
            "{} {}",
            r#"{"keys":{"openai":"sk-x"}} x"#,
            r#"{"keys":{"openai":"sk-x",}}"#,
            r#"{"keys":{"openai":"sk-\q"}}"#,
            r#"{"keys":{"openai":01}}"#,
            r#"{"keys":{"openai":NaN123}}"#,
            r#"{"keys":{"openai":"sk-x"} "openrouter":"sk-y"}}"#,
        ] {
            assert!(
                matches!(
                    parse_settings_document(document),
                    SettingsDocument::Malformed
                ),
                "accepted {document:?}"
            );
        }
    }

    #[test]
    fn non_object_roots_and_values_are_ignored() {
        assert_eq!(keys("42"), Vec::<String>::new());
        assert_eq!(keys(r#"{"keys":"sk-x"}"#), Vec::<String>::new());
        assert_eq!(
            keys(r#"{"keys":[{"openai":"sk-x"}]}"#),
            Vec::<String>::new()
        );
        assert_eq!(
            keys(r#"{"keys":{"openai":{"nested":"sk-x"}}}"#),
            Vec::<String>::new()
        );
        assert_eq!(
            keys(r#"{"keys":{"openai":"sk-x","openrouter":"sk-y"}}"#),
            ["openai=sk-x", "openrouter=sk-y"]
        );
    }
}
