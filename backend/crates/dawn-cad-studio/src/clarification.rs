//! Structured visual-key clarifications for open engineering dimensions.
//!
//! When a design request still has unresolved dimensions or feature choices,
//! a chat turn may attach a [`ClarificationSpec`] alongside its prose reply.
//! The UI renders this as an explicitly marked **schematic key (not built)**
//! with interactive controls that compose an auditable plain-English reply.
//! Nothing in this module ever compiles geometry or claims a part was built.

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::chat_design::ParsedIntent;

const MAX_TITLE_CHARS: usize = 160;
const MAX_TEXT_CHARS: usize = 240;
const MAX_ID_CHARS: usize = 48;
const MAX_SECTIONS: usize = 12;
const MAX_QUESTIONS: usize = 8;
const MAX_OPTIONS: usize = 8;
const MAX_PARAMS: usize = 4;
const MAX_POINTS: usize = 64;
const MAX_CALLOUTS: usize = 16;
const MAX_MM: f64 = 10_000.0;

/// Compact prompt addendum teaching remote models how to attach an optional
/// interactive Visual Key (`{"clarification": ...}`) when asking the engineer
/// to confirm open dimensions or feature geometry.
pub const VISUAL_KEY_INSTRUCTION: &str = r#"VISUAL KEY (optional, only while values are still open and you are NOT emitting a DesignIntent or assembly_plan):
When asking the engineer to confirm open dimensions or feature choices (for example segment lengths, shoulder reliefs, hole patterns, or tolerances), you may append one fenced ```json block holding {"clarification":{"title":"...","summary":"...","diagram":...,"questions":[...]}} so Dawn CAD renders an interactive schematic key beside your prose. Never include "script", "template", or "assembly_plan" in a clarification block, and keep all stated user dimensions exact while marking suggestions only in "suggested" / "suggested_mm" / "recommended":true.
- diagram kinds:
  * {"kind":"stepped_shaft","total_length_mm":120,"sections":[{"id":"L1","label":"Input","diameter_mm":12,"suggested_mm":30},...],"shoulders":[{"id":"S1","between":["L1","L2"],"label":"Ø12 → Ø20"},...]}
  * {"kind":"plate_bracket","width_mm":60,"height_mm":45,"depth_mm":40,"thickness_mm":6,"callouts":[{"id":"W","label":"Width","x":0.5,"y":0.1}]}
  * {"kind":"profile_2d","plane":"XZ","points":[[0,0],[15,0],[15,40],[0,40]],"callouts":[{"id":"A","label":"Step","x":15,"y":40}]}
  * {"kind":"options_only"}
- question kinds:
  * {"kind":"split_length","id":"lengths","label":"Segment lengths","total_mm":120,"fields":[{"key":"L1","label":"Ø12 Input","diameter_mm":12,"suggested":30},...]}
  * {"kind":"single_choice","id":"relief","label":"Shoulder relief","options":[{"id":"undercut","label":"Undercut groove","detail":"1 mm wide × 0.5 mm deep","visual":"undercut_groove","recommended":true,"params":[{"key":"w","label":"Width w","unit":"mm","default_value":1.0,"min":0.25,"max":5,"step":0.25},{"key":"d","label":"Depth d","unit":"mm","default_value":0.5,"min":0.1,"max":2.5,"step":0.1}]},{"id":"step","label":"1 mm relief step","visual":"relief_step"},{"id":"none","label":"Sharp 90° shoulder","visual":"sharp_shoulder"}]}
  * {"kind":"multi_choice","id":"shoulders","label":"Apply relief at","options":[{"id":"S1","label":"S1 (Ø12 → Ø20)","recommended":true},...]}
  * {"kind":"number_field","id":"wall","label":"Wall thickness","unit":"mm","suggested":4,"callout_id":"T"}"#;

/// One interactive schematic key attached to a clarifying assistant turn.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ClarificationSpec {
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub diagram: ClarificationDiagram,
    pub questions: Vec<ClarificationQuestion>,
}

/// Parametric schematic primitive rendered deterministically by the UI.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ClarificationDiagram {
    SteppedShaft {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        total_length_mm: Option<f64>,
        sections: Vec<ShaftSection>,
        #[serde(default)]
        shoulders: Vec<ShaftShoulder>,
    },
    PlateBracket {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        width_mm: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        height_mm: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        depth_mm: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        thickness_mm: Option<f64>,
        #[serde(default)]
        callouts: Vec<DiagramCallout>,
    },
    Profile2d {
        plane: String,
        points: Vec<[f64; 2]>,
        #[serde(default)]
        callouts: Vec<DiagramCallout>,
    },
    OptionsOnly {},
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ShaftSection {
    pub id: String,
    pub label: String,
    pub diameter_mm: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub length_mm: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggested_mm: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ShaftShoulder {
    pub id: String,
    pub between: [String; 2],
    pub label: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DiagramCallout {
    pub id: String,
    pub label: String,
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ClarificationQuestion {
    SplitLength {
        id: String,
        label: String,
        total_mm: f64,
        fields: Vec<LengthField>,
    },
    SingleChoice {
        id: String,
        label: String,
        options: Vec<ChoiceOption>,
    },
    MultiChoice {
        id: String,
        label: String,
        options: Vec<ChoiceOption>,
    },
    NumberField {
        id: String,
        label: String,
        unit: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        suggested: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        min: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        callout_id: Option<String>,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LengthField {
    pub key: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diameter_mm: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggested: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ChoiceOption {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visual: Option<String>,
    #[serde(default)]
    pub recommended: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub params: Vec<NumericParam>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NumericParam {
    pub key: String,
    pub label: String,
    pub unit: String,
    pub default_value: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<f64>,
}

/// Extract and validate an optional `{"clarification": ...}` JSON block from a
/// model reply.
///
/// Returns `None` when no clarification block exists, when the block also
/// carries a `DesignIntent` or `assembly_plan`, or when any bound fails.
#[must_use]
pub fn extract_clarification(reply: &str) -> Option<ClarificationSpec> {
    let raw = extract_fenced_json(reply).or_else(|| extract_bare_object(reply))?;
    let parsed: Value = serde_json::from_str(raw).ok()?;
    let object = parsed.as_object()?;
    if object.contains_key("script")
        || object.contains_key("template")
        || object.contains_key("assembly_plan")
    {
        return None;
    }
    let payload = object.get("clarification")?.clone();
    let spec: ClarificationSpec = serde_json::from_value(payload).ok()?;
    validate_spec(&spec).then_some(spec)
}

fn extract_fenced_json(text: &str) -> Option<&str> {
    static PATTERN: &str = r"(?is)```(?:json)?\s*(\{.*\})\s*```";
    let regex = Regex::new(PATTERN).ok()?;
    regex
        .captures(text)
        .and_then(|caps| caps.get(1))
        .map(|m| m.as_str().trim())
}

fn extract_bare_object(text: &str) -> Option<&str> {
    let trimmed = text.trim();
    if trimmed.starts_with('{') && trimmed.ends_with('}') {
        Some(trimmed)
    } else {
        None
    }
}

fn valid_text(value: &str, max: usize) -> bool {
    let trimmed = value.trim();
    !trimmed.is_empty() && trimmed.chars().count() <= max
}

fn valid_pos(value: f64) -> bool {
    value.is_finite() && value > 0.0 && value <= MAX_MM
}

fn valid_opt_pos(value: Option<f64>) -> bool {
    value.is_none_or(valid_pos)
}

fn valid_callout(callout: &DiagramCallout) -> bool {
    valid_text(&callout.id, MAX_ID_CHARS)
        && valid_text(&callout.label, MAX_TEXT_CHARS)
        && callout.x.is_finite()
        && callout.y.is_finite()
}

fn validate_diagram(diagram: &ClarificationDiagram) -> bool {
    match diagram {
        ClarificationDiagram::SteppedShaft {
            total_length_mm,
            sections,
            shoulders,
        } => {
            valid_opt_pos(*total_length_mm)
                && !sections.is_empty()
                && sections.len() <= MAX_SECTIONS
                && shoulders.len() <= MAX_SECTIONS
                && sections.iter().all(|s| {
                    valid_text(&s.id, MAX_ID_CHARS)
                        && valid_text(&s.label, MAX_TEXT_CHARS)
                        && valid_pos(s.diameter_mm)
                        && valid_opt_pos(s.length_mm)
                        && valid_opt_pos(s.suggested_mm)
                })
                && shoulders.iter().all(|sh| {
                    valid_text(&sh.id, MAX_ID_CHARS)
                        && valid_text(&sh.label, MAX_TEXT_CHARS)
                        && valid_text(&sh.between[0], MAX_ID_CHARS)
                        && valid_text(&sh.between[1], MAX_ID_CHARS)
                })
        }
        ClarificationDiagram::PlateBracket {
            width_mm,
            height_mm,
            depth_mm,
            thickness_mm,
            callouts,
        } => {
            valid_opt_pos(*width_mm)
                && valid_opt_pos(*height_mm)
                && valid_opt_pos(*depth_mm)
                && valid_opt_pos(*thickness_mm)
                && callouts.len() <= MAX_CALLOUTS
                && callouts.iter().all(valid_callout)
        }
        ClarificationDiagram::Profile2d {
            plane,
            points,
            callouts,
        } => {
            matches!(plane.as_str(), "XY" | "XZ" | "YZ")
                && points.len() >= 3
                && points.len() <= MAX_POINTS
                && points
                    .iter()
                    .all(|pt| pt[0].is_finite() && pt[1].is_finite())
                && callouts.len() <= MAX_CALLOUTS
                && callouts.iter().all(valid_callout)
        }
        ClarificationDiagram::OptionsOnly {} => true,
    }
}

fn validate_option(option: &ChoiceOption) -> bool {
    valid_text(&option.id, MAX_ID_CHARS)
        && valid_text(&option.label, MAX_TEXT_CHARS)
        && option
            .detail
            .as_deref()
            .is_none_or(|d| valid_text(d, MAX_TEXT_CHARS))
        && option
            .visual
            .as_deref()
            .is_none_or(|v| valid_text(v, MAX_ID_CHARS))
        && option.params.len() <= MAX_PARAMS
        && option.params.iter().all(|p| {
            valid_text(&p.key, MAX_ID_CHARS)
                && valid_text(&p.label, MAX_TEXT_CHARS)
                && valid_text(&p.unit, 16)
                && valid_pos(p.default_value)
                && valid_opt_pos(p.min)
                && valid_opt_pos(p.max)
                && valid_opt_pos(p.step)
        })
}

fn validate_question(question: &ClarificationQuestion) -> bool {
    match question {
        ClarificationQuestion::SplitLength {
            id,
            label,
            total_mm,
            fields,
        } => {
            valid_text(id, MAX_ID_CHARS)
                && valid_text(label, MAX_TEXT_CHARS)
                && valid_pos(*total_mm)
                && fields.len() >= 2
                && fields.len() <= MAX_SECTIONS
                && fields.iter().all(|f| {
                    valid_text(&f.key, MAX_ID_CHARS)
                        && valid_text(&f.label, MAX_TEXT_CHARS)
                        && valid_opt_pos(f.diameter_mm)
                        && valid_opt_pos(f.value)
                        && valid_opt_pos(f.suggested)
                })
        }
        ClarificationQuestion::SingleChoice { id, label, options }
        | ClarificationQuestion::MultiChoice { id, label, options } => {
            valid_text(id, MAX_ID_CHARS)
                && valid_text(label, MAX_TEXT_CHARS)
                && !options.is_empty()
                && options.len() <= MAX_OPTIONS
                && options.iter().all(validate_option)
        }
        ClarificationQuestion::NumberField {
            id,
            label,
            unit,
            suggested,
            min,
            max,
            callout_id,
        } => {
            valid_text(id, MAX_ID_CHARS)
                && valid_text(label, MAX_TEXT_CHARS)
                && valid_text(unit, 16)
                && valid_opt_pos(*suggested)
                && valid_opt_pos(*min)
                && valid_opt_pos(*max)
                && callout_id
                    .as_deref()
                    .is_none_or(|c| valid_text(c, MAX_ID_CHARS))
        }
    }
}

/// Validate a [`ClarificationSpec`] against size, count and numeric bounds.
#[must_use]
pub fn validate_spec(spec: &ClarificationSpec) -> bool {
    valid_text(&spec.title, MAX_TITLE_CHARS)
        && spec
            .summary
            .as_deref()
            .is_none_or(|s| valid_text(s, MAX_TEXT_CHARS))
        && !spec.questions.is_empty()
        && spec.questions.len() <= MAX_QUESTIONS
        && validate_diagram(&spec.diagram)
        && spec.questions.iter().all(validate_question)
}

/// Build an interactive Visual Key for local-helper design turns whose prompt
/// left required values open. Uses only numbers stated in `prompt`, clearly
/// marking any starting splits as suggestions.
#[must_use]
pub fn clarification_for_local_parsed(
    parsed: &ParsedIntent,
    prompt: &str,
) -> Option<ClarificationSpec> {
    if parsed.intent.is_some() || parsed.missing.is_empty() {
        return None;
    }
    match parsed.family.as_deref()? {
        "stepped_shaft" => stepped_shaft_clarification(parsed, prompt),
        "l_bracket" => l_bracket_clarification(parsed, prompt),
        "housing_envelope" => housing_clarification(parsed),
        _ => None,
    }
}

fn stepped_shaft_clarification(parsed: &ParsedIntent, prompt: &str) -> Option<ClarificationSpec> {
    let lower = prompt.to_ascii_lowercase();
    let total_length_mm = extract_overall_length(&lower);
    let named_sections = extract_shaft_sections(&lower);

    let (sections, shoulders) = if named_sections.len() >= 2 {
        let count = named_sections.len();
        let splits = total_length_mm.map(|total| suggested_splits(total, count));
        let secs: Vec<ShaftSection> = named_sections
            .iter()
            .enumerate()
            .map(|(i, (label, dia))| ShaftSection {
                id: format!("L{}", i + 1),
                label: (*label).to_owned(),
                diameter_mm: *dia,
                length_mm: None,
                suggested_mm: splits.as_ref().map(|s| s[i]),
            })
            .collect();
        let shs: Vec<ShaftShoulder> = (0..secs.len().saturating_sub(1))
            .map(|i| ShaftShoulder {
                id: format!("S{}", i + 1),
                between: [secs[i].id.clone(), secs[i + 1].id.clone()],
                label: format!("Ø{} → Ø{}", secs[i].diameter_mm, secs[i + 1].diameter_mm),
            })
            .collect();
        (secs, shs)
    } else {
        return generic_missing_clarification("Stepped shaft — open dimensions", &parsed.missing);
    };

    let mut questions = Vec::new();
    if let Some(total) = total_length_mm {
        let fields = sections
            .iter()
            .map(|s| LengthField {
                key: s.id.clone(),
                label: format!("Ø{} {}", s.diameter_mm, s.label),
                diameter_mm: Some(s.diameter_mm),
                value: None,
                suggested: s.suggested_mm,
            })
            .collect();
        questions.push(ClarificationQuestion::SplitLength {
            id: "segment_lengths".to_owned(),
            label: format!("Segment lengths (must total {total} mm)"),
            total_mm: total,
            fields,
        });
    } else {
        for s in &sections {
            questions.push(ClarificationQuestion::NumberField {
                id: s.id.clone(),
                label: format!("{} length (Ø{} mm)", s.label, s.diameter_mm),
                unit: "mm".to_owned(),
                suggested: None,
                min: Some(1.0),
                max: Some(1000.0),
                callout_id: Some(s.id.clone()),
            });
        }
    }

    if lower.contains("relief") || lower.contains("undercut") || lower.contains("groove") {
        let relief_width = extract_relief_mm(&lower).unwrap_or(1.0);
        questions.push(ClarificationQuestion::SingleChoice {
            id: "relief_type".to_owned(),
            label: "Shoulder relief geometry".to_owned(),
            options: vec![
                ChoiceOption {
                    id: "undercut".to_owned(),
                    label: "Undercut groove".to_owned(),
                    detail: Some("Recessed radially below the smaller journal so a bearing seats flush".to_owned()),
                    visual: Some("undercut_groove".to_owned()),
                    recommended: true,
                    params: vec![
                        NumericParam {
                            key: "w".to_owned(),
                            label: "Width w".to_owned(),
                            unit: "mm".to_owned(),
                            default_value: relief_width,
                            min: Some(0.25),
                            max: Some(5.0),
                            step: Some(0.25),
                        },
                        NumericParam {
                            key: "d".to_owned(),
                            label: "Radial depth d".to_owned(),
                            unit: "mm".to_owned(),
                            default_value: 0.5,
                            min: Some(0.1),
                            max: Some(2.5),
                            step: Some(0.1),
                        },
                    ],
                },
                ChoiceOption {
                    id: "step".to_owned(),
                    label: format!("{relief_width} mm relief step"),
                    detail: Some("Intermediate axial clearance collar without undercutting the journal".to_owned()),
                    visual: Some("relief_step".to_owned()),
                    recommended: false,
                    params: Vec::new(),
                },
                ChoiceOption {
                    id: "none".to_owned(),
                    label: "Sharp 90° shoulder".to_owned(),
                    detail: Some("Square step with no relief groove".to_owned()),
                    visual: Some("sharp_shoulder".to_owned()),
                    recommended: false,
                    params: Vec::new(),
                },
            ],
        });
        if !shoulders.is_empty() {
            questions.push(ClarificationQuestion::MultiChoice {
                id: "relief_shoulders".to_owned(),
                label: "Apply relief at shoulders".to_owned(),
                options: shoulders
                    .iter()
                    .map(|sh| ChoiceOption {
                        id: sh.id.clone(),
                        label: format!("{} ({})", sh.id, sh.label),
                        detail: None,
                        visual: None,
                        recommended: true,
                        params: Vec::new(),
                    })
                    .collect(),
            });
        }
    }

    let spec = ClarificationSpec {
        title: "Stepped shaft — open dimensions".to_owned(),
        summary: Some(
            "Confirm segment lengths and shoulder relief below. Nothing is built until you confirm."
                .to_owned(),
        ),
        diagram: ClarificationDiagram::SteppedShaft {
            total_length_mm,
            sections,
            shoulders,
        },
        questions,
    };
    validate_spec(&spec).then_some(spec)
}

fn l_bracket_clarification(parsed: &ParsedIntent, _prompt: &str) -> Option<ClarificationSpec> {
    let mut questions = Vec::new();
    for field in &parsed.missing {
        let (label, unit) = human_field(field);
        questions.push(ClarificationQuestion::NumberField {
            id: field.clone(),
            label,
            unit,
            suggested: None,
            min: Some(1.0),
            max: Some(2000.0),
            callout_id: Some(field.clone()),
        });
    }
    if questions.is_empty() {
        return None;
    }
    let spec = ClarificationSpec {
        title: "L-bracket — open dimensions".to_owned(),
        summary: Some("State the remaining bracket dimensions to build the B-Rep solid.".to_owned()),
        diagram: ClarificationDiagram::PlateBracket {
            width_mm: None,
            height_mm: None,
            depth_mm: None,
            thickness_mm: None,
            callouts: Vec::new(),
        },
        questions,
    };
    validate_spec(&spec).then_some(spec)
}

fn housing_clarification(parsed: &ParsedIntent) -> Option<ClarificationSpec> {
    generic_missing_clarification("Housing envelope — open dimensions", &parsed.missing)
}

fn generic_missing_clarification(title: &str, missing: &[String]) -> Option<ClarificationSpec> {
    let questions: Vec<ClarificationQuestion> = missing
        .iter()
        .take(MAX_QUESTIONS)
        .map(|field| {
            let (label, unit) = human_field(field);
            ClarificationQuestion::NumberField {
                id: field.clone(),
                label,
                unit,
                suggested: None,
                min: Some(0.1),
                max: Some(5000.0),
                callout_id: None,
            }
        })
        .collect();
    if questions.is_empty() {
        return None;
    }
    let spec = ClarificationSpec {
        title: title.to_owned(),
        summary: Some("Fill in the remaining values below to continue.".to_owned()),
        diagram: ClarificationDiagram::OptionsOnly {},
        questions,
    };
    validate_spec(&spec).then_some(spec)
}

fn human_field(field: &str) -> (String, String) {
    let clean = field
        .trim_end_matches("_mm")
        .replace('_', " ");
    let mut chars = clean.chars();
    let label = match chars.next() {
        Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
        None => field.to_owned(),
    };
    let unit = if field.contains("count") {
        "pcs".to_owned()
    } else if field.contains("angle") {
        "deg".to_owned()
    } else {
        "mm".to_owned()
    };
    (label, unit)
}

fn extract_overall_length(lower: &str) -> Option<f64> {
    let re = Regex::new(
        r"(\d+(?:\.\d+)?)\s*mm\s+(?:overall|long|total|length)|(?:overall|total)\s+(?:length\s+)?(?:of\s+)?(\d+(?:\.\d+)?)\s*mm",
    )
    .ok()?;
    let caps = re.captures(lower)?;
    let num = caps.get(1).or_else(|| caps.get(2))?.as_str();
    num.parse::<f64>().ok().filter(|v| valid_pos(*v))
}

fn extract_relief_mm(lower: &str) -> Option<f64> {
    let re = Regex::new(r"(\d+(?:\.\d+)?)\s*mm\s+(?:shoulder\s+)?(?:relief|undercut|groove)").ok()?;
    re.captures(lower)?
        .get(1)?
        .as_str()
        .parse::<f64>()
        .ok()
        .filter(|v| valid_pos(*v))
}

fn extract_shaft_sections(lower: &str) -> Vec<(&'static str, f64)> {
    // Capture named diameters in prompt order (input, bearing seat, journal, output, etc.)
    let re = Regex::new(
        r"(?:Ø|ø|dia(?:meter)?\s*)?(\d+(?:\.\d+)?)\s*mm\s+(input(?:\s+section)?|bearing\s+seat|bearing|output(?:\s+section)?|drive|journal|flange|hub|collar|shank)",
    )
    .ok();
    let mut out = Vec::new();
    if let Some(re) = re {
        for caps in re.captures_iter(lower) {
            if out.len() >= MAX_SECTIONS {
                break;
            }
            let Some(val) = caps.get(1).and_then(|m| m.as_str().parse::<f64>().ok()) else {
                continue;
            };
            if !valid_pos(val) {
                continue;
            }
            let raw_label = caps.get(2).map(|m| m.as_str()).unwrap_or("section");
            let label = if raw_label.starts_with("input") {
                "Input"
            } else if raw_label.starts_with("bearing") {
                "Bearing seat"
            } else if raw_label.starts_with("output") {
                "Output"
            } else if raw_label.starts_with("drive") {
                "Drive"
            } else if raw_label.starts_with("journal") {
                "Journal"
            } else {
                "Section"
            };
            out.push((label, val));
        }
    }
    out
}

fn suggested_splits(total: f64, count: usize) -> Vec<f64> {
    if count == 3 && (total - 120.0).abs() < 0.01 {
        return vec![30.0, 50.0, 40.0];
    }
    if count == 0 {
        return Vec::new();
    }
    if count == 3 {
        let a = (total * 0.25).round();
        let b = (total * 0.42).round();
        let c = (total - a - b).max(1.0);
        return vec![a, b, c];
    }
    let base = (total / count as f64).floor().max(1.0);
    let mut out = vec![base; count];
    let remainder = total - base * count as f64;
    if let Some(mid) = out.get_mut(count / 2) {
        *mid += remainder;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_valid_clarification_block_and_ignores_design_scripts() {
        let reply = r#"A few dimensions are open:

```json
{
  "clarification": {
    "title": "Stepped shaft — open dimensions",
    "diagram": {
      "kind": "stepped_shaft",
      "total_length_mm": 120,
      "sections": [
        { "id": "L1", "label": "Input", "diameter_mm": 12, "suggested_mm": 30 },
        { "id": "L2", "label": "Bearing seat", "diameter_mm": 20, "suggested_mm": 50 },
        { "id": "L3", "label": "Output", "diameter_mm": 10, "suggested_mm": 40 }
      ],
      "shoulders": [
        { "id": "S1", "between": ["L1", "L2"], "label": "Ø12 → Ø20" },
        { "id": "S2", "between": ["L2", "L3"], "label": "Ø20 → Ø10" }
      ]
    },
    "questions": [
      {
        "kind": "split_length",
        "id": "lengths",
        "label": "Segment lengths",
        "total_mm": 120,
        "fields": [
          { "key": "L1", "label": "Ø12 Input", "diameter_mm": 12, "suggested": 30 },
          { "key": "L2", "label": "Ø20 Bearing seat", "diameter_mm": 20, "suggested": 50 },
          { "key": "L3", "label": "Ø10 Output", "diameter_mm": 10, "suggested": 40 }
        ]
      }
    ]
  }
}
```"#;
        let spec = extract_clarification(reply).expect("should extract valid clarification");
        assert_eq!(spec.title, "Stepped shaft — open dimensions");
        assert_eq!(spec.questions.len(), 1);

        let design_reply = r#"```json
{"script":{"summary":"box","components":[]}}
```"#;
        assert!(extract_clarification(design_reply).is_none());
    }

    #[test]
    fn local_stepped_shaft_starter_prompt_builds_visual_key() {
        let parsed = ParsedIntent {
            family: Some("stepped_shaft".to_owned()),
            intent: None,
            missing: vec!["segment_lengths_mm".to_owned()],
            notes: Vec::new(),
        };
        let prompt = "Design a stepped shaft with a 12 mm input section, a 20 mm bearing seat and a 10 mm output, 120 mm overall. Include a 1 mm shoulder relief.";
        let spec = clarification_for_local_parsed(&parsed, prompt)
            .expect("should emit stepped shaft visual key");
        match &spec.diagram {
            ClarificationDiagram::SteppedShaft {
                total_length_mm,
                sections,
                shoulders,
            } => {
                assert_eq!(*total_length_mm, Some(120.0));
                assert_eq!(sections.len(), 3);
                assert_eq!(sections[0].diameter_mm, 12.0);
                assert_eq!(sections[1].diameter_mm, 20.0);
                assert_eq!(sections[2].diameter_mm, 10.0);
                assert_eq!(shoulders.len(), 2);
            }
            other => panic!("expected stepped_shaft diagram, got {other:?}"),
        }
        assert_eq!(spec.questions.len(), 3);
    }

    #[test]
    fn rejects_invalid_bounds() {
        let bad = r#"```json
{"clarification":{"title":"Bad","diagram":{"kind":"options_only"},"questions":[{"kind":"number_field","id":"x","label":"X","unit":"mm","suggested":-5}]}}
```"#;
        assert!(extract_clarification(bad).is_none());
    }
}
