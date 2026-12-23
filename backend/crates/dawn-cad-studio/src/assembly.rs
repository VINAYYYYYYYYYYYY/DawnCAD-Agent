//! Assemblies built part by part.
//!
//! A single model reply that has to carry every part, every position and
//! every feature of a mechanism drops the details that make the mechanism
//! recognisable: the 2026-11-10 screw jack came back as a stack of plain
//! cylinders. For an assembly the model therefore returns an
//! `assembly_plan` instead of a script: each part with its own full spec, the
//! features it must have, and how it connects to an earlier part. The turn
//! then asks for each part on its own, checks each one, and places the parts
//! in code from the stated connections.
//!
//! Everything in this module is pure: parsing and validating the plan, the
//! part prompts, the feature check, the analytic bounding boxes, the layout,
//! the overlap check and the final DesignIntent. The orchestration (model
//! calls, validation and the build) lives in [`crate::chat_design`].
//!
//! The layout never uses a kernel. Every bounding box is computed from the
//! script itself (sketch extents, extrude lengths, revolve radii), so the
//! selected CAD provider stays the only measuring authority of the result.

use serde_json::{Map, Value, json};

/// The fewest parts a plan may have; one or two parts stay a plain script.
pub const MIN_PLAN_PARTS: usize = 3;
/// The most parts a plan may have: the design limit of 64 components.
pub const MAX_PLAN_PARTS: usize = 64;
/// The longest spec one part may carry, in characters.
pub const MAX_PART_SPEC_CHARS: usize = 2_000;
/// The longest plan summary, in characters; a longer one is cut at a word.
pub const MAX_PLAN_SUMMARY_CHARS: usize = 400;
/// The longest material text, the DesignIntent's own bound; a longer one is
/// cut at a word.
pub const MAX_PLAN_MATERIAL_CHARS: usize = 64;
/// How many part calls run at the same time.
pub const PART_CALL_CONCURRENCY: usize = 6;
/// The most overlap notes one turn reports.
pub const MAX_OVERLAP_NOTES: usize = 8;
/// The features a part may declare. Each one is checked after the part is
/// authored, against the steps it actually has.
pub const PLAN_FEATURES: [&str; 6] = ["thread", "cross_hole", "polygon", "hole", "taper", "coil"];

const MAX_MM: f64 = 5_000.0;
/// Two boxes that share less than this on an axis do not overlap.
const TOUCH_MM: f64 = 0.01;
/// A fit looser than this on each side has clearance.
const CLEARANCE_MM: f64 = 0.05;
/// Room for a cut that runs past the material, the compilers' own margin.
const THROUGH_MM: f64 = 1.0;

/// The face of an earlier part that a part is placed on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Face {
    /// +Z.
    Top,
    /// -Z.
    Bottom,
    /// -X.
    Left,
    /// +X.
    Right,
    /// -Y.
    Front,
    /// +Y.
    Back,
}

impl Face {
    fn parse(text: &str) -> Option<Self> {
        match text.trim().to_ascii_lowercase().as_str() {
            "top" => Some(Self::Top),
            "bottom" => Some(Self::Bottom),
            "left" => Some(Self::Left),
            "right" => Some(Self::Right),
            "front" => Some(Self::Front),
            "back" => Some(Self::Back),
            _ => None,
        }
    }

    /// The axis the face looks along, and whether it looks the positive way.
    fn axis(self) -> (usize, bool) {
        match self {
            Self::Top => (2, true),
            Self::Bottom => (2, false),
            Self::Right => (0, true),
            Self::Left => (0, false),
            Self::Back => (1, true),
            Self::Front => (1, false),
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Top => "top",
            Self::Bottom => "bottom",
            Self::Left => "left",
            Self::Right => "right",
            Self::Front => "front",
            Self::Back => "back",
        }
    }
}

/// Where one part goes.
#[derive(Clone, Debug, PartialEq)]
pub enum Placement {
    /// The part's own origin goes to this point.
    At([f64; 3]),
    /// The part's box centre goes to a point given in an earlier part's own
    /// coordinates, such as the centre of a hole a bar passes through.
    In {
        /// The earlier part.
        parent: String,
        /// The point in the earlier part's own coordinates.
        centre: [f64; 3],
    },
    /// The part is centred on a face of an earlier part and touches it.
    On {
        /// The earlier part.
        parent: String,
        /// The face of the earlier part.
        face: Face,
        /// How far the part sinks into the earlier part (negative lifts it).
        inset: f64,
        /// A final shift.
        offset: [f64; 3],
    },
}

/// One part of a plan.
#[derive(Clone, Debug, PartialEq)]
pub struct PlanPart {
    /// The component name.
    pub name: String,
    /// Everything needed to build this part alone.
    pub spec: String,
    /// The features the part must have.
    pub features: Vec<String>,
    /// Where the part goes.
    pub place: Placement,
    /// Degrees the part is turned about its own X, then Y, then Z axis
    /// before it is placed. Zero for an upright part.
    pub rotate: [f64; 3],
}

/// A validated assembly plan.
#[derive(Clone, Debug, PartialEq)]
pub struct AssemblyPlan {
    /// One line about the whole assembly.
    pub summary: String,
    /// The material, when the user stated one.
    pub material: Option<String>,
    /// The parts in build and placement order.
    pub parts: Vec<PlanPart>,
    /// Groups of parts that are one solid.
    pub fuse: Vec<Vec<String>>,
}

/// The plan as the JSON [`parse_plan`] reads, so a stored plan round-trips.
#[must_use]
pub fn plan_json(plan: &AssemblyPlan) -> Value {
    let parts: Vec<Value> = plan
        .parts
        .iter()
        .map(|part| {
            let place = match &part.place {
                Placement::At(at) => json!({"at": at}),
                Placement::In { parent, centre } => json!({"in": parent, "centre": centre}),
                Placement::On {
                    parent,
                    face,
                    inset,
                    offset,
                } => json!({"on": parent, "face": face.name(), "inset": inset, "offset": offset}),
            };
            let mut place = place;
            if part.rotate != [0.0; 3] {
                place["rotate"] = json!(part.rotate);
            }
            let mut value = json!({"name": part.name, "spec": part.spec, "place": place});
            if !part.features.is_empty() {
                value["features"] = json!(part.features);
            }
            value
        })
        .collect();
    let mut value = json!({"summary": plan.summary, "parts": parts});
    if let Some(material) = &plan.material {
        value["material"] = json!(material);
    }
    if !plan.fuse.is_empty() {
        value["fuse"] = json!(plan.fuse);
    }
    value
}

/// The plan a model reply carries.
///
/// `None` when the reply's JSON block is not an assembly plan (it is then a
/// DesignIntent, validated the usual way); `Some(Err)` when it is a plan that
/// breaks a rule, with the reason the repair call is given.
#[must_use]
pub fn plan_in_reply(reply: &str) -> Option<Result<AssemblyPlan, String>> {
    let block = crate::chat_design::extract_design_json_block(reply)?;
    let value: Value = serde_json::from_str(&block).ok()?;
    let plan = value.get("assembly_plan")?;
    Some(parse_plan(plan))
}

/// Validate one plan object.
///
/// # Errors
///
/// Returns the first broken rule in plain words.
pub fn parse_plan(value: &Value) -> Result<AssemblyPlan, String> {
    let Some(map) = value.as_object() else {
        return Err("assembly_plan must be an object".to_owned());
    };
    let summary = clipped_text(map.get("summary"), "summary", MAX_PLAN_SUMMARY_CHARS)?;
    let material = match map.get("material") {
        None | Some(Value::Null) => None,
        Some(value) => Some(clipped_text(
            Some(value),
            "material",
            MAX_PLAN_MATERIAL_CHARS,
        )?),
    };
    let Some(items) = map.get("parts").and_then(Value::as_array) else {
        return Err("assembly_plan.parts must be a list of parts".to_owned());
    };
    if items.len() < MIN_PLAN_PARTS || items.len() > MAX_PLAN_PARTS {
        return Err(format!(
            "an assembly plan needs {MIN_PLAN_PARTS} to {MAX_PLAN_PARTS} parts, not {}; \
             one or two parts are a plain script",
            items.len()
        ));
    }
    let mut parts: Vec<PlanPart> = Vec::with_capacity(items.len());
    for (index, item) in items.iter().enumerate() {
        let part = parse_part(item, index, &parts)?;
        parts.push(part);
    }
    let mut fuse = Vec::new();
    let mut fused: Vec<&str> = Vec::new();
    if let Some(groups) = map.get("fuse") {
        let Some(groups) = groups.as_array() else {
            return Err("assembly_plan.fuse must be a list of part-name lists".to_owned());
        };
        for group in groups {
            let Some(names) = group.as_array() else {
                return Err("assembly_plan.fuse must be a list of part-name lists".to_owned());
            };
            let mut members = Vec::new();
            for name in names {
                let Some(name) = name.as_str() else {
                    return Err("a fuse group lists part names".to_owned());
                };
                if !parts.iter().any(|part| part.name == name) {
                    return Err(format!("the fuse group names an unknown part '{name}'"));
                }
                if fused.contains(&name) || members.iter().any(|member: &String| member == name) {
                    return Err(format!("part '{name}' is in more than one fuse group"));
                }
                members.push(name.to_owned());
            }
            if members.len() < 2 {
                return Err("a fuse group needs at least two parts".to_owned());
            }
            fused.extend(names.iter().filter_map(Value::as_str));
            fuse.push(members);
        }
    }
    Ok(AssemblyPlan {
        summary,
        material,
        parts,
        fuse,
    })
}

fn parse_part(item: &Value, index: usize, earlier: &[PlanPart]) -> Result<PlanPart, String> {
    let Some(map) = item.as_object() else {
        return Err(format!("part {index} must be an object"));
    };
    let Some(name) = map.get("name").and_then(Value::as_str) else {
        return Err(format!("part {index} needs a name"));
    };
    if !is_component_name(name) {
        return Err(format!(
            "part name '{name}' must start with a letter and use only letters, digits, _ or - (at most 40)"
        ));
    }
    if earlier.iter().any(|part| part.name == name) {
        return Err(format!("two parts are named '{name}'"));
    }
    let spec = bounded_text(
        map.get("spec"),
        &format!("part '{name}' spec"),
        MAX_PART_SPEC_CHARS,
    )?;
    let mut features = Vec::new();
    if let Some(list) = map.get("features") {
        let Some(list) = list.as_array() else {
            return Err(format!("part '{name}' features must be a list"));
        };
        for feature in list {
            let Some(feature) = feature.as_str() else {
                return Err(format!("part '{name}' features must be names"));
            };
            let feature = feature.trim().to_ascii_lowercase();
            if !PLAN_FEATURES.contains(&feature.as_str()) {
                return Err(format!(
                    "part '{name}' has an unknown feature '{feature}'; use only {}",
                    PLAN_FEATURES.join(", ")
                ));
            }
            if !features.contains(&feature) {
                features.push(feature);
            }
        }
    }
    let place = parse_place(map.get("place"), name, earlier)?;
    let rotate = parse_rotate(map.get("place"), name)?;
    Ok(PlanPart {
        name: name.to_owned(),
        spec,
        features,
        place,
        rotate,
    })
}

/// The optional `rotate: [rx, ry, rz]` of a place, in degrees.
fn parse_rotate(value: Option<&Value>, name: &str) -> Result<[f64; 3], String> {
    let Some(rotate) = value.and_then(|place| place.get("rotate")) else {
        return Ok([0.0; 3]);
    };
    if rotate.is_null() {
        return Ok([0.0; 3]);
    }
    let angles = vector(rotate, &format!("part '{name}' rotate"))?;
    if angles.iter().any(|angle| angle.abs() > 360.0) {
        return Err(format!(
            "part '{name}' rotate must be three angles within -360 to 360 degrees"
        ));
    }
    Ok(angles)
}

fn parse_place(
    value: Option<&Value>,
    name: &str,
    earlier: &[PlanPart],
) -> Result<Placement, String> {
    let map = match value {
        None | Some(Value::Null) if earlier.is_empty() => {
            return Ok(Placement::At([0.0, 0.0, 0.0]));
        }
        None | Some(Value::Null) => {
            return Err(format!(
                "part '{name}' needs a place: {{\"on\": an earlier part, \"face\": ...}} or {{\"at\": [x, y, z]}}"
            ));
        }
        Some(Value::Object(map)) => map,
        Some(_) => return Err(format!("part '{name}' place must be an object")),
    };
    for key in map.keys() {
        if ![
            "at", "on", "face", "inset", "offset", "in", "centre", "center", "rotate",
        ]
        .contains(&key.as_str())
        {
            return Err(format!(
                "part '{name}' place has an unknown field '{key}'; use at; or in and centre; or on, face, inset and offset; and optionally rotate"
            ));
        }
    }
    if let Some(parent) = map.get("in") {
        let Some(parent) = parent.as_str() else {
            return Err(format!("part '{name}' place in must name an earlier part"));
        };
        if !earlier.iter().any(|part| part.name == parent) {
            return Err(format!(
                "part '{name}' is placed in '{parent}', which is not an earlier part; list a part after the part it is placed in"
            ));
        }
        let Some(centre) = map.get("centre").or_else(|| map.get("center")) else {
            return Err(format!(
                "part '{name}' placed in '{parent}' needs a centre [x, y, z] in '{parent}' own coordinates"
            ));
        };
        return Ok(Placement::In {
            parent: parent.to_owned(),
            centre: vector(centre, &format!("part '{name}' centre"))?,
        });
    }
    if let Some(at) = map.get("at") {
        if map.contains_key("on") {
            return Err(format!(
                "part '{name}' place uses both at and on; choose one"
            ));
        }
        return Ok(Placement::At(vector(at, &format!("part '{name}' at"))?));
    }
    let Some(parent) = map.get("on").and_then(Value::as_str) else {
        return Err(format!(
            "part '{name}' place needs at [x, y, z] or on an earlier part"
        ));
    };
    if !earlier.iter().any(|part| part.name == parent) {
        return Err(format!(
            "part '{name}' is placed on '{parent}', which is not an earlier part; list a part after the part it sits on"
        ));
    }
    let face = match map.get("face") {
        None | Some(Value::Null) => Face::Top,
        Some(value) => value.as_str().and_then(Face::parse).ok_or_else(|| {
            format!("part '{name}' face must be top, bottom, left, right, front or back")
        })?,
    };
    let inset = match map.get("inset") {
        None | Some(Value::Null) => 0.0,
        Some(value) => number(value, &format!("part '{name}' inset"))?,
    };
    let offset = match map.get("offset") {
        None | Some(Value::Null) => [0.0; 3],
        Some(value) => vector(value, &format!("part '{name}' offset"))?,
    };
    Ok(Placement::On {
        parent: parent.to_owned(),
        face,
        inset,
        offset,
    })
}

/// Nonempty text, cut at the last word boundary within `limit` characters.
/// Used for prose (summary, material) where a long answer should not refuse
/// the whole plan.
fn clipped_text(value: Option<&Value>, label: &str, limit: usize) -> Result<String, String> {
    let text = value.and_then(Value::as_str).map(str::trim).unwrap_or("");
    if text.is_empty() {
        return Err(format!("{label} must be nonempty text"));
    }
    if text.chars().count() <= limit {
        return Ok(text.to_owned());
    }
    let cut: String = text.chars().take(limit).collect();
    let clipped = match cut.rfind(char::is_whitespace) {
        Some(end) if end > limit / 2 => &cut[..end],
        _ => cut.as_str(),
    };
    Ok(clipped
        .trim_end_matches(|c: char| c.is_whitespace() || c == ',' || c == ';')
        .to_owned())
}

fn bounded_text(value: Option<&Value>, label: &str, limit: usize) -> Result<String, String> {
    let text = value.and_then(Value::as_str).map(str::trim).unwrap_or("");
    if text.is_empty() {
        return Err(format!("{label} must be nonempty text"));
    }
    if text.chars().count() > limit {
        return Err(format!("{label} must be at most {limit} characters"));
    }
    Ok(text.to_owned())
}

fn number(value: &Value, label: &str) -> Result<f64, String> {
    let Some(number) = value.as_f64().filter(|number| number.is_finite()) else {
        return Err(format!("{label} must be a finite number"));
    };
    if number.abs() > MAX_MM {
        return Err(format!("{label} is outside the model bounds"));
    }
    Ok(number)
}

fn vector(value: &Value, label: &str) -> Result<[f64; 3], String> {
    let Some(items) = value.as_array().filter(|items| items.len() == 3) else {
        return Err(format!("{label} must be [x, y, z]"));
    };
    Ok([
        number(&items[0], label)?,
        number(&items[1], label)?,
        number(&items[2], label)?,
    ])
}

fn is_component_name(value: &str) -> bool {
    let bytes = value.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 40
        && bytes[0].is_ascii_alphabetic()
        && bytes[1..]
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

// ---------------------------------------------------------------------------
// Part prompts
// ---------------------------------------------------------------------------

/// The instruction every part call carries.
pub const ASSEMBLY_PART_INSTRUCTION: &str = r#"You are Dawn CAD, building ONE part of an assembly. The assembly plan below was agreed with the user; Dawn CAD builds each part on its own and then places the parts from the connections in the plan, so build only the part you are asked for, in its own coordinates.

Answer with exactly one fenced ```json block holding {"component":{"name":"<the part name>","steps":[...]}} and nothing else. If the spec lacks a value you need, do not guess: answer with one short sentence naming the missing value and no JSON.

Every step is an object whose "op" is exactly one of "sketch", "extrude", "revolve", "pocket", "helix" or "coil"; the shape of a sketch goes in its "profile" ("rectangle", "circle" or "polygon"), never in "op". For example, a 50 mm round head 40 mm tall with a 12 mm cross hole 20 mm below its top, and a 30 mm threaded shank below it, is:
{"component":{"name":"screw","steps":[{"op":"sketch","plane":"XY","profile":"circle","diameter":30},{"op":"extrude","length":250},{"op":"helix","diameter":30,"pitch":6,"length":250},{"op":"sketch","plane":"XZ","profile":"polygon","points":[[0,250],[25,250],[25,290],[0,290]]},{"op":"revolve","angle":360},{"op":"sketch","plane":"YZ","profile":"circle","diameter":12,"x":0,"y":270},{"op":"pocket"}]}}

Steps, all in millimetres: sketch a rectangle (width, height; x/y is its lower-left corner), a circle (diameter; x/y is its centre) or a polygon (points: 3 to 64 [x, y] vertices in order, not repeating the first; x/y shifts them) on XY, XZ or YZ; extrude it by length; pocket it, omitting length for through-all or giving length for a finite depth; revolve a rectangle or polygon by angle (default 360); add a helix (diameter, pitch, length) after a solid for an external thread; add a coil (diameter of the wire centre line, width of the wire, pitch, length) for a coil spring. Each sketch is consumed by the next extrude, revolve or pocket, and the part must end with a solid. A circle is never revolved; extrude it.

Every length and size must be positive. To extend towards −Y, −X or −Z, place the solid at its far end instead of using a negative length. The XZ extrude direction is fixed.

Planes: every sketch lies on its plane through the part origin. XY maps (x, y) to (x, y, 0) and extrudes and cuts along +Z; XZ maps (x, y) to (x, 0, y) and extrudes and cuts along -Y; YZ maps (x, y) to (0, x, y) and extrudes and cuts along +X.

Stand round parts upright along +Z, centred on x = 0, y = 0, with the bottom at z = 0. A turned part (a tapered body, a stepped shaft, a screw, a cap, a collar, a cup) is a half-profile on XZ with x as the radius (x >= 0) and y as the height, revolved 360 about the Z axis; a profile that starts at x > 0 leaves a bore. A hexagon is a 6-point polygon: across flats F means a corner radius of F / sqrt(3). A plain cylinder is a circle on XY, extruded.

Pockets: a pocket on the plane of the sketch that made the solid opens on the face on that plane (on XY, the bottom face at z = 0) and runs along that plane's normal. A pocket sketched on another plane is a cross hole: it cuts straight through the whole part in both directions and takes no length. For a 10 mm hole along X through a part standing on XY at height h, sketch a 10 mm circle on YZ at x = 0, y = h; along Y, sketch it on XZ at x = 0, y = h. Every pocket must cut material the part already has.

A helix adds a thread ring of max(1, 0.08 x diameter) mm outside the diameter, from z = 0.5 to the helix length, around the Z axis. A helix is a screw thread, never a spring. A coil spring is one coil step, alone or after the solid it winds on: {"op":"coil","diameter":<wire centre-line diameter>,"width":<wire diameter>,"pitch":<per turn, larger than the width>,"length":<free length>}; it stands on z = 0 about the Z axis and leaves an open bore of diameter - width. A tyre or any ring with a round section is a polygon of 16 to 32 points tracing that section on XZ, all at x > 0, revolved 360. Anything another part passes through must be wider than that part's outer size there; use the clearance the spec states.

Build the part upright in its own coordinates even when the plan turns it: Dawn CAD applies the plan's turn when it places the part.

Use only the dimensions in the spec and the plan; you may compute coordinates from them. Build every feature listed for the part."#;

/// The prompt that asks for one part.
#[must_use]
pub fn part_prompt(plan: &AssemblyPlan, index: usize, request: &str) -> String {
    let part = &plan.parts[index];
    let mut lines = vec![
        ASSEMBLY_PART_INSTRUCTION.to_owned(),
        String::new(),
        format!("ASSEMBLY: {}", plan.summary),
    ];
    if let Some(material) = &plan.material {
        lines.push(format!("MATERIAL: {material}"));
    }
    lines.push("PARTS:".to_owned());
    for other in &plan.parts {
        lines.push(format!(
            "- {} ({}): {}",
            other.name,
            part_place_text(other),
            other.spec
        ));
    }
    lines.push(String::new());
    lines.push("THE USER'S LATEST MESSAGE:".to_owned());
    lines.push(request.trim().to_owned());
    lines.push(String::new());
    lines.push(format!("BUILD THIS PART NOW: {}", part.name));
    lines.push(format!("SPEC: {}", part.spec));
    let features = if part.features.is_empty() {
        "none listed".to_owned()
    } else {
        part.features
            .iter()
            .map(|feature| feature_text(feature))
            .collect::<Vec<_>>()
            .join("; ")
    };
    lines.push(format!("REQUIRED FEATURES: {features}"));
    lines.push(format!("IT IS PLACED: {}.", part_place_text(part)));
    let carried: Vec<String> = plan
        .parts
        .iter()
        .filter_map(|other| match &other.place {
            Placement::On { parent, .. } | Placement::In { parent, .. } if parent == &part.name => {
                Some(format!("{} ({})", other.name, part_place_text(other)))
            }
            _ => None,
        })
        .collect();
    if !carried.is_empty() {
        lines.push(format!("PARTS PLACED ON IT: {}.", carried.join("; ")));
    }
    lines.join("\n")
}

/// Build the complete context for revising one existing assembly component.
#[must_use]
pub fn part_revision_prompt(intent: &Value, name: &str, request: &str) -> String {
    let components = intent
        .pointer("/script/components")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let assembly = intent
        .pointer("/script/assembly")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let details: Vec<_> = components
        .iter()
        .map(|component| {
            let part_name = component.get("name").and_then(Value::as_str).unwrap_or("");
            let place = assembly.iter().find(|step| {
                step.get("op").and_then(Value::as_str) == Some("place")
                    && step.get("component").and_then(Value::as_str) == Some(part_name)
            });
            let at = ["x", "y", "z"].map(|axis| {
                place
                    .and_then(|step| step.get(axis))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0)
            });
            let bounds = part_geometry(component).map(|geometry| geometry.bounds.shifted(at));
            (part_name, component, at, bounds)
        })
        .collect();
    let mut lines = vec![
        ASSEMBLY_PART_INSTRUCTION.to_owned(),
        format!(
            "ASSEMBLY: {}",
            intent
                .pointer("/script/summary")
                .and_then(Value::as_str)
                .unwrap_or("")
        ),
        "PARTS:".to_owned(),
    ];
    for (part, _, _, bounds) in &details {
        lines.push(format!("- {part}: {}", box_text(*bounds)));
    }
    lines.push(format!("THE USER'S LATEST MESSAGE:\n{}", request.trim()));
    if let Some((_, component, at, bounds)) = details.iter().find(|(part, _, _, _)| *part == name) {
        lines.push(format!("REVISE THIS PART NOW: {name}\nCURRENT COMPONENT: {component}\nIT IS PLACED AT: {}, {}, {}", at[0], at[1], at[2]));
        let nearby: Vec<_> = details
            .iter()
            .filter(|(other, _, _, other_bounds)| {
                *other != name
                    && bounds.zip(*other_bounds).is_some_and(|(a, b)| {
                        (0..3).all(|i| {
                            a.min[i] <= b.max[i] + TOUCH_MM && b.min[i] <= a.max[i] + TOUCH_MM
                        })
                    })
            })
            .map(|(other, _, _, bounds)| format!("{other}: {}", box_text(*bounds)))
            .collect();
        lines.push(format!(
            "PARTS PLACED ON OR AROUND IT: {}",
            if nearby.is_empty() {
                "none".to_owned()
            } else {
                nearby.join("; ")
            }
        ));
    }
    lines.push("Keep every value the user did not ask to change. Answer with one fenced json block containing the revised component only.".to_owned());
    if let Some(reference) = mechanism_reference(&[
        request,
        intent
            .pointer("/script/summary")
            .and_then(Value::as_str)
            .unwrap_or(""),
    ]) {
        lines.push(reference);
    }
    lines.join("\n")
}

/// A suggested change that awaits the user's approval.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Suggestion {
    /// Part to change.
    pub part: String,
    /// Proposed change.
    pub change: String,
    /// Reason for the proposal.
    pub reason: String,
    /// Origin of the proposal.
    pub source: &'static str,
}

/// Ask for possible knock-on changes with before and after context.
#[must_use]
pub fn impact_review_prompt(
    base: &Value,
    revised: &Value,
    changed: &[String],
    fits: &[FitResult],
) -> String {
    let summary = base
        .pointer("/script/summary")
        .and_then(Value::as_str)
        .unwrap_or("");
    let component = |intent: &Value, name: &str| -> String {
        intent
            .pointer("/script/components")
            .and_then(Value::as_array)
            .and_then(|items| {
                items
                    .iter()
                    .find(|item| item.get("name").and_then(Value::as_str) == Some(name))
            })
            .map_or_else(|| "null".to_owned(), Value::to_string)
    };
    let mut lines = vec![
        IMPACT_REVIEW_INSTRUCTION.to_owned(),
        String::new(),
        format!("ASSEMBLY: {summary}"),
        String::new(),
        "CHANGED PARTS (before, then after, in each part's own coordinates):".to_owned(),
    ];
    for name in changed {
        lines.push(format!("- {name} BEFORE: {}", component(base, name)));
        lines.push(format!("  {name} AFTER:  {}", component(revised, name)));
    }
    lines.push(String::new());
    lines.push("EVERY PART AS PLACED NOW (box in the assembly, mm):".to_owned());
    lines.extend(placed_boxes(revised).into_iter().map(|(name, text)| {
        let mark = if changed.contains(&name) {
            " (changed)"
        } else {
            ""
        };
        format!("- {name}{mark}: {text}")
    }));
    lines.push(String::new());
    if fits.is_empty() {
        lines.push("FIT CHECK AFTER THE CHANGE: no overlaps.".to_owned());
    } else {
        lines.push("FIT CHECK AFTER THE CHANGE:".to_owned());
        lines.extend(fits.iter().map(|fit| format!("- {}", fit.message)));
    }
    let texts = [summary];
    if let Some(reference) = mechanism_reference(&texts) {
        lines.push(String::new());
        lines.push(reference);
    }
    lines.join("\n")
}

/// What the impact review is for and how it must answer.
const IMPACT_REVIEW_INSTRUCTION: &str = "You are Dawn CAD, reviewing an assembly right after the user changed one or more of its parts. The changed parts are already rebuilt; the other parts are still exactly as before. Say which OTHER parts must change so the assembly still fits and works: a bore or seat that must follow a new shaft or spigot diameter, a part that must move because the part under it got taller or shorter, a clearance or thread that no longer matches, a hole pattern that must follow a moved feature. Each suggestion names one other part and one concrete change with numbers in mm (for example \"bore the nut to 52 mm\" or \"move the cup up 20 mm to z 230\"), and a short reason from the dimensions below. Do not suggest changes to the changed parts, cosmetic changes, or changes the dimensions do not call for; when nothing else must change, answer an empty list. Answer with one fenced json block: {\"suggestions\":[{\"part\":\"name\",\"change\":\"...\",\"reason\":\"...\"}]}, at most 8 entries.";

/// A placed box as `x a..b, y a..b, z a..b mm`.
fn box_text(bounds: Option<Aabb>) -> String {
    bounds.map_or_else(
        || "size not known".to_owned(),
        |b| {
            format!(
                "x {:.1}..{:.1}, y {:.1}..{:.1}, z {:.1}..{:.1} mm",
                b.min[0], b.max[0], b.min[1], b.max[1], b.min[2], b.max[2]
            )
        },
    )
}

/// Each part's placed box as `x a..b, y a..b, z a..b mm`, in script order.
fn placed_boxes(intent: &Value) -> Vec<(String, String)> {
    let components = intent
        .pointer("/script/components")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let assembly = intent
        .pointer("/script/assembly")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    components
        .iter()
        .map(|component| {
            let name = component
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let place = assembly.iter().find(|step| {
                step.get("op").and_then(Value::as_str) == Some("place")
                    && step.get("component").and_then(Value::as_str) == Some(name.as_str())
            });
            let read = |key: &str| {
                place
                    .and_then(|step| step.get(key))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0)
            };
            let at = ["x", "y", "z"].map(read);
            let turn = ["rx", "ry", "rz"].map(read);
            let text = box_text(
                part_geometry(component).map(|geometry| geometry.bounds.rotated(turn).shifted(at)),
            );
            (name, text)
        })
        .collect()
}

/// Parse and filter model suggestions to known, untouched parts.
#[must_use]
pub fn impact_suggestions(
    reply: &str,
    part_names: &[String],
    revised: &[String],
) -> Vec<Suggestion> {
    let Some(block) = crate::chat_design::extract_design_json_block(reply) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_str::<Value>(&block) else {
        return Vec::new();
    };
    let Some(rows) = value.get("suggestions").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out: Vec<Suggestion> = Vec::new();
    for row in rows {
        let (Some(part), Some(change), Some(reason)) = (
            row.get("part").and_then(Value::as_str),
            row.get("change").and_then(Value::as_str),
            row.get("reason").and_then(Value::as_str),
        ) else {
            continue;
        };
        let part = part.trim();
        let change = change.trim();
        let reason = reason.trim();
        if !part_names.iter().any(|name| name == part)
            || revised.iter().any(|name| name == part)
            || out.iter().any(|entry| entry.part == part)
            || change.is_empty()
            || reason.is_empty()
        {
            continue;
        }
        out.push(Suggestion {
            part: part.to_owned(),
            change: change.chars().take(300).collect(),
            reason: reason.chars().take(300).collect(),
            source: "model",
        });
        if out.len() == 8 {
            break;
        }
    }
    out
}

/// The prompt that asks for one part again, with the reason it was refused.
#[must_use]
pub fn part_repair_prompt(
    plan: &AssemblyPlan,
    index: usize,
    request: &str,
    error: &str,
    previous: &str,
) -> String {
    let mut error: String = error.chars().take(600).collect();
    if error.contains("unknown operation") {
        error.push_str(
            " (op must be exactly sketch, extrude, revolve, pocket, helix or coil; a rectangle, circle or polygon is the profile of a sketch step)",
        );
    }
    let previous: String = previous.chars().take(20_000).collect();
    format!(
        "{}\n\nYOUR PREVIOUS ANSWER FOR THIS PART WAS REFUSED: {error}\nPREVIOUS ANSWER:\n{previous}\n\nReturn the corrected part as one ```json block.",
        part_prompt(plan, index, request)
    )
}

/// The prompt that asks for a broken plan again.
#[must_use]
pub fn plan_repair_prompt(base_prompt: &str, error: &str, previous: &str) -> String {
    let error: String = error.chars().take(600).collect();
    let previous: String = previous.chars().take(40_000).collect();
    format!(
        "{base_prompt}\n\nYOUR PREVIOUS ASSEMBLY PLAN WAS REFUSED: {error}\nPREVIOUS ANSWER:\n{previous}\n\nReturn the corrected assembly plan as one ```json block."
    )
}

fn placement_text(place: &Placement) -> String {
    match place {
        Placement::At([x, y, z]) => format!("its origin at ({x}, {y}, {z})"),
        Placement::In {
            parent,
            centre: [x, y, z],
        } => format!("centred on the point ({x}, {y}, {z}) of {parent}'s own coordinates"),
        Placement::On {
            parent,
            face,
            inset,
            offset,
        } => {
            let mut text = format!("centred on the {} face of {parent}", face.name());
            if *inset > 0.0 {
                text.push_str(&format!(", sunk {inset} mm into it"));
            } else if *inset < 0.0 {
                text.push_str(&format!(", {} mm clear of it", -inset));
            }
            if offset.iter().any(|value| *value != 0.0) {
                text.push_str(&format!(
                    ", shifted by ({}, {}, {})",
                    offset[0], offset[1], offset[2]
                ));
            }
            text
        }
    }
}

/// Where a plan part goes, with the turn it is given.
fn part_place_text(part: &PlanPart) -> String {
    let mut text = placement_text(&part.place);
    let turns: Vec<String> = ["X", "Y", "Z"]
        .into_iter()
        .zip(part.rotate)
        .filter(|(_, angle)| *angle != 0.0)
        .map(|(axis, angle)| format!("{angle} deg about {axis}"))
        .collect();
    if !turns.is_empty() {
        text.push_str(&format!(
            ", turned {} (about its own origin, before it is placed)",
            turns.join(" then ")
        ));
    }
    text
}

fn feature_text(feature: &str) -> String {
    match feature {
        "coil" => "coil spring (a coil step)".to_owned(),
        "thread" => "thread (a helix step)".to_owned(),
        "cross_hole" => "cross hole (a pocket sketched on another plane than the solid)".to_owned(),
        "polygon" => "polygon outline (a polygon sketch)".to_owned(),
        "hole" => "hole or bore (a pocket)".to_owned(),
        "taper" => "taper (a revolved polygon profile)".to_owned(),
        other => other.to_owned(),
    }
}

// ---------------------------------------------------------------------------
// Part replies and the feature check
// ---------------------------------------------------------------------------

/// Read the one component a part reply carries, named as the plan names it.
///
/// The model is asked for `{"component": {...}}`; a bare component, a
/// `{"components": [one]}` list or a whole one-component DesignIntent are
/// accepted too, because they mean the same thing.
///
/// # Errors
///
/// Returns why the reply holds no single component.
pub fn part_component(reply: &str, name: &str) -> Result<Value, String> {
    let Some(block) = crate::chat_design::extract_design_json_block(reply) else {
        let said: String = reply.trim().chars().take(300).collect();
        return Err(if said.is_empty() {
            "the reply held no JSON block".to_owned()
        } else {
            format!("the reply held no JSON block; it said: {said}")
        });
    };
    let value: Value = serde_json::from_str(&block)
        .map_err(|error| format!("the JSON block is not valid JSON: {error}"))?;
    let component = if let Some(component) = value.get("component") {
        component.clone()
    } else if value.get("steps").is_some() {
        value.clone()
    } else {
        let list = value
            .get("components")
            .or_else(|| {
                value
                    .get("script")
                    .and_then(|script| script.get("components"))
            })
            .and_then(Value::as_array);
        match list {
            Some(list) if list.len() == 1 => list[0].clone(),
            Some(_) => return Err("build exactly one component for this part".to_owned()),
            None => return Err("the JSON block holds no component".to_owned()),
        }
    };
    let Value::Object(mut map) = component else {
        return Err("the component must be an object".to_owned());
    };
    map.insert("name".to_owned(), Value::String(name.to_owned()));
    Ok(Value::Object(map))
}

/// The DesignIntent for one part on its own, placed at the origin.
///
/// This is the same one-component design the per-part call validates, used
/// to probe whether a single part still fails a CAD provider's strict check.
#[must_use]
pub fn single_component_intent(plan: &AssemblyPlan, index: usize, component: &Value) -> Value {
    let name = plan
        .parts
        .get(index)
        .map(|part| part.name.as_str())
        .unwrap_or_default();
    let summary: String = format!("{name}, a part of: {}", plan.summary)
        .chars()
        .take(MAX_PLAN_SUMMARY_CHARS)
        .collect();
    json!({
        "script": {
            "summary": summary,
            "components": [component],
            "assembly": [{"op": "place", "component": name, "x": 0, "y": 0, "z": 0}],
        }
    })
}

/// The DesignIntent text that validates one part on its own.
#[must_use]
pub fn part_intent_text(component: &Value, plan: &AssemblyPlan, name: &str) -> String {
    let summary: String = format!("{name}, a part of: {}", plan.summary)
        .chars()
        .take(MAX_PLAN_SUMMARY_CHARS)
        .collect();
    json!({"script": {"summary": summary, "components": [component]}}).to_string()
}

/// The validated component inside a validated one-part intent.
#[must_use]
pub fn validated_component(intent: &Value) -> Option<Value> {
    intent
        .get("script")?
        .get("components")?
        .as_array()?
        .first()
        .cloned()
}

/// The listed features the component's steps do not have.
#[must_use]
pub fn missing_features(component: &Value, features: &[String]) -> Vec<String> {
    let steps = component_steps(component);
    let mut pending: Option<&Value> = None;
    let mut solid_plane: Option<String> = None;
    let mut revolved = false;
    let mut found: Vec<&'static str> = Vec::new();
    for step in &steps {
        match text(step, "op") {
            "sketch" => {
                if text(step, "profile") == "polygon"
                    || step.get("points").is_some_and(Value::is_array)
                {
                    found.push("polygon");
                }
                pending = Some(step);
            }
            "extrude" => {
                revolved = false;
                solid_plane = pending.map(|sketch| plane(sketch).to_owned());
                pending = None;
            }
            "revolve" => {
                revolved = true;
                if let Some(sketch) = pending {
                    if text(sketch, "profile") == "polygon" {
                        found.push("taper");
                    }
                    solid_plane = Some(plane(sketch).to_owned());
                }
                pending = None;
            }
            "pocket" => {
                found.push("hole");
                if let (Some(sketch), Some(solid)) = (pending, solid_plane.as_deref()) {
                    if plane(sketch) != solid
                        || (revolved
                            && plane(sketch) != "XY"
                            && step.get("length").is_none_or(Value::is_null))
                    {
                        found.push("cross_hole");
                    }
                }
                pending = None;
            }
            "helix" => found.push("thread"),
            "coil" => {
                found.push("coil");
                solid_plane.get_or_insert_with(|| "XY".to_owned());
            }
            _ => {}
        }
    }
    features
        .iter()
        .filter(|feature| !found.contains(&feature.as_str()))
        .cloned()
        .collect()
}

/// The words the repair call is given for missing features.
#[must_use]
pub fn missing_features_error(missing: &[String]) -> String {
    format!(
        "the plan lists these features for this part but the steps do not build them: {}",
        missing
            .iter()
            .map(|feature| feature_text(feature))
            .collect::<Vec<_>>()
            .join("; ")
    )
}

fn component_steps(component: &Value) -> Vec<Value> {
    component
        .get("steps")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn text<'a>(step: &'a Value, key: &str) -> &'a str {
    step.get(key).and_then(Value::as_str).unwrap_or("")
}

fn plane(step: &Value) -> &str {
    match text(step, "plane") {
        "" => "XY",
        other => other,
    }
}

fn field(step: &Value, key: &str) -> Option<f64> {
    step.get(key).and_then(Value::as_f64)
}

// ---------------------------------------------------------------------------
// Analytic geometry
// ---------------------------------------------------------------------------

/// An axis-aligned box in millimetres.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Aabb {
    /// The lowest corner.
    pub min: [f64; 3],
    /// The highest corner.
    pub max: [f64; 3],
}

impl Aabb {
    fn union(self, other: Self) -> Self {
        Self {
            min: [
                self.min[0].min(other.min[0]),
                self.min[1].min(other.min[1]),
                self.min[2].min(other.min[2]),
            ],
            max: [
                self.max[0].max(other.max[0]),
                self.max[1].max(other.max[1]),
                self.max[2].max(other.max[2]),
            ],
        }
    }

    fn shifted(self, by: [f64; 3]) -> Self {
        Self {
            min: [
                self.min[0] + by[0],
                self.min[1] + by[1],
                self.min[2] + by[2],
            ],
            max: [
                self.max[0] + by[0],
                self.max[1] + by[1],
                self.max[2] + by[2],
            ],
        }
    }

    /// The box around this box turned by `rotate` (degrees about X, then Y,
    /// then Z) about the origin.
    fn rotated(self, rotate: [f64; 3]) -> Self {
        if rotate == [0.0; 3] {
            return self;
        }
        let mut out = Self {
            min: [f64::INFINITY; 3],
            max: [f64::NEG_INFINITY; 3],
        };
        for corner in 0..8 {
            let point = [
                if corner & 1 == 0 {
                    self.min[0]
                } else {
                    self.max[0]
                },
                if corner & 2 == 0 {
                    self.min[1]
                } else {
                    self.max[1]
                },
                if corner & 4 == 0 {
                    self.min[2]
                } else {
                    self.max[2]
                },
            ];
            let turned = rotate_point(point, rotate);
            for (axis, value) in turned.into_iter().enumerate() {
                out.min[axis] = out.min[axis].min(value);
                out.max[axis] = out.max[axis].max(value);
            }
        }
        out
    }

    fn centre(self, axis: usize) -> f64 {
        (self.min[axis] + self.max[axis]) / 2.0
    }

    fn intersection(self, other: Self) -> Option<Self> {
        let mut out = self;
        for axis in 0..3 {
            out.min[axis] = self.min[axis].max(other.min[axis]);
            out.max[axis] = self.max[axis].min(other.max[axis]);
            if out.max[axis] - out.min[axis] <= TOUCH_MM {
                return None;
            }
        }
        Some(out)
    }
}

/// Turn a point about the origin: `rotate[0]` degrees about X first, then
/// `rotate[1]` about Y, then `rotate[2]` about Z, the order every builder
/// applies a place step's rx, ry and rz.
#[must_use]
pub fn rotate_point(point: [f64; 3], rotate: [f64; 3]) -> [f64; 3] {
    let [x, y, z] = point;
    let (sin, cos) = rotate[0].to_radians().sin_cos();
    let (y, z) = (y * cos - z * sin, y * sin + z * cos);
    let (sin, cos) = rotate[1].to_radians().sin_cos();
    let (x, z) = (x * cos + z * sin, -x * sin + z * cos);
    let (sin, cos) = rotate[2].to_radians().sin_cos();
    let (x, y) = (x * cos - y * sin, x * sin + y * cos);
    [x, y, z]
}

/// Every part's shape turned as its plan says, ready for [`layout`] and
/// the fit check.
#[must_use]
pub fn oriented(plan: &AssemblyPlan, geometry: &[PartGeometry]) -> Vec<PartGeometry> {
    plan.parts
        .iter()
        .zip(geometry)
        .map(|(part, shape)| shape.rotated(part.rotate))
        .collect()
}

/// A hole through part of a solid: its box and the axis it runs along.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hole {
    /// The space the hole clears.
    pub space: Aabb,
    /// The axis the hole runs along.
    pub axis: usize,
    /// The one solid of its part this hole is inside, when it is the bore of
    /// that solid alone (a revolve band or a thread ring) rather than a cut
    /// through the whole part.
    pub owner: Option<usize>,
}

/// The analytic shape of one part in its own coordinates.
#[derive(Clone, Debug, PartialEq)]
pub struct PartGeometry {
    /// One box per additive step.
    pub solids: Vec<Aabb>,
    /// The holes: pockets and the bore a revolved profile leaves.
    pub holes: Vec<Hole>,
    /// The box of every additive step.
    pub bounds: Aabb,
}

impl PartGeometry {
    /// The shape turned by `rotate` about its own origin. A hole keeps its
    /// meaning only when it still runs along an axis; a hole turned off the
    /// axes is left out rather than guessed.
    #[must_use]
    pub fn rotated(&self, rotate: [f64; 3]) -> Self {
        if rotate == [0.0; 3] {
            return self.clone();
        }
        let holes = self
            .holes
            .iter()
            .filter_map(|hole| {
                let mut unit = [0.0; 3];
                unit[hole.axis] = 1.0;
                let turned = rotate_point(unit, rotate);
                let axis = (0..3).find(|axis| turned[*axis].abs() > 1.0 - 1e-6)?;
                Some(Hole {
                    space: hole.space.rotated(rotate),
                    axis,
                    owner: hole.owner,
                })
            })
            .collect();
        Self {
            solids: self
                .solids
                .iter()
                .map(|solid| solid.rotated(rotate))
                .collect(),
            holes,
            bounds: self.bounds.rotated(rotate),
        }
    }

    fn shifted(&self, by: [f64; 3]) -> Self {
        Self {
            solids: self.solids.iter().map(|solid| solid.shifted(by)).collect(),
            holes: self
                .holes
                .iter()
                .map(|hole| Hole {
                    space: hole.space.shifted(by),
                    axis: hole.axis,
                    owner: hole.owner,
                })
                .collect(),
            bounds: self.bounds.shifted(by),
        }
    }
}

/// The sketch's own 2-D extent: (u0, u1, v0, v1).
fn profile_extent(sketch: &Value) -> Option<(f64, f64, f64, f64)> {
    let x = field(sketch, "x").unwrap_or(0.0);
    let y = field(sketch, "y").unwrap_or(0.0);
    match text(sketch, "profile") {
        "rectangle" => {
            let width = field(sketch, "width")?;
            let height = field(sketch, "height")?;
            Some((x, x + width, y, y + height))
        }
        "circle" => {
            let radius = field(sketch, "diameter")? / 2.0;
            Some((x - radius, x + radius, y - radius, y + radius))
        }
        "polygon" => {
            let points = sketch.get("points")?.as_array()?;
            let mut extent = (
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
            );
            for point in points {
                let pair = point.as_array()?;
                let u = pair.first()?.as_f64()? + x;
                let v = pair.get(1)?.as_f64()? + y;
                extent.0 = extent.0.min(u);
                extent.1 = extent.1.max(u);
                extent.2 = extent.2.min(v);
                extent.3 = extent.3.max(v);
            }
            Some(extent)
        }
        _ => None,
    }
}

/// The world axes a plane's (u, v) map to, and its normal axis and sign.
fn plane_axes(plane: &str) -> (usize, usize, usize, f64) {
    match plane {
        "XZ" => (0, 2, 1, -1.0),
        "YZ" => (1, 2, 0, 1.0),
        _ => (0, 1, 2, 1.0),
    }
}

/// A box from the in-plane extent and a span along the normal.
fn planar_box(plane: &str, extent: (f64, f64, f64, f64), along: (f64, f64)) -> Aabb {
    let (u_axis, v_axis, n_axis, _) = plane_axes(plane);
    let mut min = [0.0; 3];
    let mut max = [0.0; 3];
    min[u_axis] = extent.0;
    max[u_axis] = extent.1;
    min[v_axis] = extent.2;
    max[v_axis] = extent.3;
    min[n_axis] = along.0.min(along.1);
    max[n_axis] = along.0.max(along.1);
    Aabb { min, max }
}

/// The analytic bounding boxes of one validated component.
///
/// Pockets never grow a part, so the part's box is the box of its additive
/// steps. The rules follow `docs/construction-semantics.md` exactly.
#[must_use]
pub fn part_geometry(component: &Value) -> Option<PartGeometry> {
    let steps = component_steps(component);
    let mut solids: Vec<Aabb> = Vec::new();
    let mut holes: Vec<Hole> = Vec::new();
    let mut pending_holes: Vec<(Value, Option<f64>, bool)> = Vec::new();
    let mut pending: Option<&Value> = None;
    let mut solid_plane: Option<String> = None;
    for step in &steps {
        match text(step, "op") {
            "sketch" => pending = Some(step),
            "extrude" => {
                let sketch = pending.take()?;
                let extent = profile_extent(sketch)?;
                let length = field(step, "length")?;
                let (_, _, _, sign) = plane_axes(plane(sketch));
                let sign = if step.get("reversed").and_then(Value::as_bool) == Some(true) {
                    -sign
                } else {
                    sign
                };
                solids.push(planar_box(plane(sketch), extent, (0.0, sign * length)));
                solid_plane = Some(plane(sketch).to_owned());
            }
            "revolve" => {
                let sketch = pending.take()?;
                let extent = profile_extent(sketch)?;
                let sketch_plane = plane(sketch);
                if text(sketch, "profile") == "circle" {
                    // A circle revolve is lowered to an extrusion.
                    let length = field(step, "length").or_else(|| field(sketch, "diameter"))?;
                    let (_, _, _, sign) = plane_axes(sketch_plane);
                    solids.push(planar_box(sketch_plane, extent, (0.0, sign * length)));
                } else {
                    for (solid, bore) in revolved_bands(sketch_plane, sketch)? {
                        solids.push(solid);
                        if let Some(mut bore) = bore {
                            bore.owner = Some(solids.len() - 1);
                            holes.push(bore);
                        }
                    }
                }
                solid_plane = Some(sketch_plane.to_owned());
            }
            "pocket" => {
                let sketch = pending.take()?;
                let cross = solid_plane
                    .as_deref()
                    .is_some_and(|solid| solid != plane(sketch));
                pending_holes.push((sketch.clone(), field(step, "length"), cross));
            }
            "coil" => {
                let diameter = field(step, "diameter")?;
                let wire = field(step, "width")?;
                let length = field(step, "length")?;
                // A spring: a ring of wire with the open bore inside it.
                let outer = (diameter + wire) / 2.0;
                let inner = (diameter - wire) / 2.0;
                solids.push(Aabb {
                    min: [-outer, -outer, 0.0],
                    max: [outer, outer, length],
                });
                holes.push(Hole {
                    space: Aabb {
                        min: [-inner, -inner, 0.0],
                        max: [inner, inner, length],
                    },
                    axis: 2,
                    owner: Some(solids.len() - 1),
                });
                solid_plane.get_or_insert_with(|| "XY".to_owned());
            }
            "helix" => {
                let diameter = field(step, "diameter")?;
                let length = field(step, "length")?;
                // The thread is a ring from the diameter outwards, not a disc.
                let inner = diameter / 2.0;
                let radius = inner + (diameter * 0.08).max(1.0);
                let top = length.max(0.5);
                solids.push(Aabb {
                    min: [-radius, -radius, 0.0],
                    max: [radius, radius, top],
                });
                holes.push(Hole {
                    space: Aabb {
                        min: [-inner, -inner, 0.0],
                        max: [inner, inner, top],
                    },
                    axis: 2,
                    owner: Some(solids.len() - 1),
                });
            }
            _ => {}
        }
    }
    let bounds = solids.iter().copied().reduce(Aabb::union)?;
    for (sketch, length, cross) in pending_holes {
        let Some(extent) = profile_extent(&sketch) else {
            continue;
        };
        let sketch_plane = plane(&sketch);
        let (_, _, n_axis, sign) = plane_axes(sketch_plane);
        let along = if cross {
            (
                bounds.min[n_axis] - THROUGH_MM,
                bounds.max[n_axis] + THROUGH_MM,
            )
        } else if let Some(length) = length {
            (0.0, sign * length)
        } else if sign > 0.0 {
            (0.0, bounds.max[n_axis].max(0.0) + THROUGH_MM)
        } else {
            (bounds.min[n_axis].min(0.0) - THROUGH_MM, 0.0)
        };
        holes.push(Hole {
            space: planar_box(sketch_plane, extent, along),
            axis: n_axis,
            owner: None,
        });
    }
    Some(PartGeometry {
        solids,
        holes,
        bounds,
    })
}

/// The profile of a revolve as (radial, axial) vertices.
fn revolve_profile(sketch_plane: &str, sketch: &Value) -> Option<Vec<(f64, f64)>> {
    let x = field(sketch, "x").unwrap_or(0.0);
    let y = field(sketch, "y").unwrap_or(0.0);
    let uv: Vec<(f64, f64)> = match text(sketch, "profile") {
        "rectangle" => {
            let width = field(sketch, "width")?;
            let height = field(sketch, "height")?;
            vec![
                (x, y),
                (x + width, y),
                (x + width, y + height),
                (x, y + height),
            ]
        }
        "polygon" => {
            let mut points = Vec::new();
            for point in sketch.get("points")?.as_array()? {
                let pair = point.as_array()?;
                points.push((pair.first()?.as_f64()? + x, pair.get(1)?.as_f64()? + y));
            }
            points
        }
        _ => return None,
    };
    // XZ and XY: x is the radius and y runs along the axis; YZ: the reverse.
    Some(match sketch_plane {
        "YZ" => uv.into_iter().map(|(u, v)| (v, u)).collect(),
        _ => uv,
    })
}

/// The radii, at both ends of the band, of every edge that spans the band.
fn band_radii(profile: &[(f64, f64)], low: f64, high: f64) -> Vec<f64> {
    let mut radii = Vec::new();
    for index in 0..profile.len() {
        let (r0, a0) = profile[index];
        let (r1, a1) = profile[(index + 1) % profile.len()];
        if (a0 - a1).abs() <= f64::EPSILON
            || a0.min(a1) > low + TOUCH_MM
            || a0.max(a1) < high - TOUCH_MM
        {
            continue;
        }
        for at in [low, high] {
            radii.push((r0 + (r1 - r0) * (at - a0) / (a1 - a0)).abs());
        }
    }
    radii
}

/// A revolved rectangle or polygon as a stack of bands along its axis.
///
/// Between two neighbouring vertex heights the profile's outer and inner
/// radius change linearly, so each band is one box at its largest outer
/// radius, with the bore its smallest inner radius leaves. A flanged nut is
/// then a narrow body under a wide flange, not one box as wide as the flange.
fn revolved_bands(sketch_plane: &str, sketch: &Value) -> Option<Vec<(Aabb, Option<Hole>)>> {
    let profile = revolve_profile(sketch_plane, sketch)?;
    let mut heights: Vec<f64> = profile.iter().map(|(_, axial)| *axial).collect();
    heights.sort_by(f64::total_cmp);
    heights.dedup_by(|a, b| (*a - *b).abs() <= TOUCH_MM);
    let mut bands = Vec::new();
    for pair in heights.windows(2) {
        let (low, high) = (pair[0], pair[1]);
        let radii = band_radii(&profile, low, high);
        if radii.len() < 4 {
            continue;
        }
        let outer = radii.iter().copied().fold(0.0, f64::max);
        let inner = radii.iter().copied().fold(f64::INFINITY, f64::min);
        if outer <= TOUCH_MM {
            continue;
        }
        let (solid, bore) = match sketch_plane {
            "XZ" => (
                Aabb {
                    min: [-outer, -outer, low],
                    max: [outer, outer, high],
                },
                Aabb {
                    min: [-inner, -inner, low],
                    max: [inner, inner, high],
                },
            ),
            _ => (
                Aabb {
                    min: [-outer, low, -outer],
                    max: [outer, high, outer],
                },
                Aabb {
                    min: [-inner, low, -inner],
                    max: [inner, high, inner],
                },
            ),
        };
        let axis = if sketch_plane == "XZ" { 2 } else { 1 };
        let bore = (inner.is_finite() && inner > TOUCH_MM).then_some(Hole {
            space: bore,
            axis,
            owner: None,
        });
        bands.push((solid, bore));
    }
    (!bands.is_empty()).then_some(bands)
}

// ---------------------------------------------------------------------------
// Layout, overlap check and the final intent
// ---------------------------------------------------------------------------

/// Each part's translation, from the connections the plan states.
///
/// A part placed `on` a face of an earlier part is centred on that face on
/// the two other axes and touches it along the face's axis, sunk in by
/// `inset`, then moved by `offset`.
#[must_use]
pub fn layout(plan: &AssemblyPlan, geometry: &[PartGeometry]) -> Vec<[f64; 3]> {
    let mut placed: Vec<Aabb> = Vec::with_capacity(plan.parts.len());
    let mut translations: Vec<[f64; 3]> = Vec::with_capacity(plan.parts.len());
    for (index, part) in plan.parts.iter().enumerate() {
        let own = geometry[index].bounds;
        let translation = match &part.place {
            Placement::At(point) => *point,
            Placement::In { parent, centre } => {
                let parent_index = plan
                    .parts
                    .iter()
                    .position(|other| &other.name == parent)
                    .unwrap_or(0);
                let base = translations[parent_index];
                // The centre is in the parent's own coordinates, so it turns
                // with the parent.
                let point = rotate_point(*centre, plan.parts[parent_index].rotate);
                std::array::from_fn(|axis| base[axis] + point[axis] - own.centre(axis))
            }
            Placement::On {
                parent,
                face,
                inset,
                offset,
            } => {
                let parent_index = plan
                    .parts
                    .iter()
                    .position(|other| &other.name == parent)
                    .unwrap_or(0);
                let target = placed[parent_index];
                let (axis, positive) = face.axis();
                let mut translation: [f64; 3] =
                    std::array::from_fn(|other| target.centre(other) - own.centre(other));
                translation[axis] = if positive {
                    target.max[axis] - own.min[axis] - inset
                } else {
                    target.min[axis] - own.max[axis] + inset
                };
                [
                    translation[0] + offset[0],
                    translation[1] + offset[1],
                    translation[2] + offset[2],
                ]
            }
        };
        placed.push(own.shifted(translation));
        translations.push(translation);
    }
    translations
}

/// Plain-words notes about parts that overlap without a hole to pass
/// through, or that pass through a hole with no clearance.
///
/// The check is analytic and coarse (boxes, not exact shapes), so its notes
/// are reported to the user, never used to refuse the build.
#[must_use]
pub fn overlap_notes(
    plan: &AssemblyPlan,
    geometry: &[PartGeometry],
    translations: &[[f64; 3]],
) -> Vec<String> {
    let names: Vec<String> = plan.parts.iter().map(|part| part.name.clone()).collect();
    named_overlap_notes(&names, &plan.fuse, geometry, translations)
}

/// The overlap check over named parts and their fuse groups.
#[must_use]
pub fn named_overlap_notes(
    names: &[String],
    fuse: &[Vec<String>],
    geometry: &[PartGeometry],
    translations: &[[f64; 3]],
) -> Vec<String> {
    named_fit_results(names, fuse, geometry, translations)
        .into_iter()
        .map(|result| result.message)
        .collect()
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct FitResult {
    pub kind: &'static str,
    pub parts: [String; 2],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub region_mm: Option<FitRegion>,
    pub message: String,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct FitRegion {
    pub min: [f64; 3],
    pub max: [f64; 3],
}

fn named_fit_results(
    names: &[String],
    fuse: &[Vec<String>],
    geometry: &[PartGeometry],
    translations: &[[f64; 3]],
) -> Vec<FitResult> {
    let placed: Vec<PartGeometry> = geometry
        .iter()
        .zip(translations)
        .map(|(part, translation)| part.shifted(*translation))
        .collect();
    let fused = |a: &str, b: &str| {
        fuse.iter()
            .any(|group| group.iter().any(|n| n == a) && group.iter().any(|n| n == b))
    };
    let mut notes = Vec::new();
    for i in 0..placed.len() {
        for j in (i + 1)..placed.len() {
            let (a_name, b_name) = (&names[i], &names[j]);
            if fused(a_name, b_name) {
                continue;
            }
            if placed[i].bounds.intersection(placed[j].bounds).is_none() {
                continue;
            }
            if let Some((kind, region, message)) = pair_note(a_name, &placed[i], b_name, &placed[j])
            {
                notes.push(FitResult {
                    kind,
                    parts: [a_name.clone(), b_name.clone()],
                    region_mm: region.map(|bounds| FitRegion {
                        min: bounds.min,
                        max: bounds.max,
                    }),
                    message,
                });
                if notes.len() >= MAX_OVERLAP_NOTES {
                    return notes;
                }
            }
        }
    }
    notes
}

/// The number of components a validated DesignIntent's script has.
#[must_use]
pub fn script_component_count(intent: &Value) -> usize {
    intent
        .pointer("/script/components")
        .and_then(Value::as_array)
        .map_or(0, Vec::len)
}

/// The fit-check notes of any validated multi-part DesignIntent script.
///
/// Placements come from the script's own `place` steps and fuse groups from
/// its `fuse` steps; a part whose shape cannot be read is left out.
#[must_use]
pub fn script_fit_notes(intent: &Value) -> Vec<String> {
    script_fit_results(intent)
        .into_iter()
        .map(|result| result.message)
        .collect()
}

#[must_use]
pub fn script_fit_results(intent: &Value) -> Vec<FitResult> {
    let Some(parts) = placed_parts(intent) else {
        return Vec::new();
    };
    named_fit_results(
        &parts.names,
        &parts.fuse,
        &parts.geometry,
        &parts.translations,
    )
}

/// The named parts of a validated multi-part script, with their analytic
/// shapes, `place` translations and fuse groups.
struct PlacedParts {
    names: Vec<String>,
    geometry: Vec<PartGeometry>,
    translations: Vec<[f64; 3]>,
    fuse: Vec<Vec<String>>,
}

fn placed_parts(intent: &Value) -> Option<PlacedParts> {
    let components = intent
        .pointer("/script/components")
        .and_then(Value::as_array)?;
    if components.len() < 2 {
        return None;
    }
    let assembly = intent
        .pointer("/script/assembly")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut names = Vec::new();
    let mut geometry = Vec::new();
    let mut translations = Vec::new();
    for component in components {
        let Some(name) = component.get("name").and_then(Value::as_str) else {
            continue;
        };
        let Some(shape) = part_geometry(component) else {
            continue;
        };
        let place = assembly.iter().find(|step| {
            step.get("op").and_then(Value::as_str) == Some("place")
                && step.get("component").and_then(Value::as_str) == Some(name)
        });
        let at = |key: &str| place.and_then(|step| field(step, key)).unwrap_or(0.0);
        names.push(name.to_owned());
        geometry.push(shape.rotated([at("rx"), at("ry"), at("rz")]));
        translations.push([at("x"), at("y"), at("z")]);
    }
    let fuse: Vec<Vec<String>> = assembly
        .iter()
        .filter(|step| step.get("op").and_then(Value::as_str) == Some("fuse"))
        .filter_map(|step| step.get("components").and_then(Value::as_array))
        .map(|names| {
            names
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .collect();
    Some(PlacedParts {
        names,
        geometry,
        translations,
        fuse,
    })
}

/// Which part each run of display-mesh triangles belongs to.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct PartRuns {
    /// The part names, in script order.
    pub names: Vec<String>,
    /// `[part index, triangle count]` in mesh order; index -1 when no part's
    /// analytic box holds the triangle.
    pub runs: Vec<(i64, usize)>,
}

/// Tag the display mesh's triangles with the parts of a multi-part script.
///
/// The mesh is the engine's STEP re-imported as one buffer, so it carries no
/// part names. Each triangle goes to the part whose placed analytic box
/// (revolve bands, extrudes) holds its centre most tightly; nested parts
/// (a screw in a nut) resolve to the inner one. This is a display mapping
/// for selection and highlight only, never a measurement.
#[must_use]
pub fn triangle_part_runs(intent: &Value, positions: &[f64], indices: &[u32]) -> Option<PartRuns> {
    let parts = placed_parts(intent)?;
    let placed: Vec<PartGeometry> = parts
        .geometry
        .iter()
        .zip(&parts.translations)
        .map(|(shape, by)| shape.shifted(*by))
        .collect();
    let point = |index: u32| -> Option<[f64; 3]> {
        let at = usize::try_from(index).ok()? * 3;
        Some([
            *positions.get(at)?,
            *positions.get(at + 1)?,
            *positions.get(at + 2)?,
        ])
    };
    // First tag every triangle by the tightest box that holds its centre.
    let mut tags: Vec<i64> = Vec::with_capacity(indices.len() / 3);
    for corners in indices.chunks_exact(3) {
        let centre = match (point(corners[0]), point(corners[1]), point(corners[2])) {
            (Some(a), Some(b), Some(c)) => [
                (a[0] + b[0] + c[0]) / 3.0,
                (a[1] + b[1] + c[1]) / 3.0,
                (a[2] + b[2] + c[2]) / 3.0,
            ],
            _ => [f64::NAN; 3],
        };
        let mut best: (i64, f64) = (-1, f64::INFINITY);
        for (index, part) in placed.iter().enumerate() {
            for solid in &part.solids {
                let inside = (0..3).all(|axis| {
                    centre[axis] >= solid.min[axis] - TOUCH_MM
                        && centre[axis] <= solid.max[axis] + TOUCH_MM
                });
                if !inside {
                    continue;
                }
                let volume: f64 = (0..3)
                    .map(|axis| (solid.max[axis] - solid.min[axis]).max(TOUCH_MM))
                    .product();
                if volume < best.1 {
                    best = (i64::try_from(index).unwrap_or(-1), volume);
                }
            }
        }
        tags.push(best.0);
    }
    // The tessellation gives every CAD face its own vertices, so triangles
    // that share a vertex belong to one face, and one face belongs to one
    // part: each face takes the tag most of its triangles have. A cylinder
    // bore whose chord centres dip into a neighbour's box stays whole.
    let triangles = tags.len();
    let mut parent: Vec<usize> = (0..triangles).collect();
    fn root(parent: &mut [usize], mut at: usize) -> usize {
        while parent[at] != at {
            parent[at] = parent[parent[at]];
            at = parent[at];
        }
        at
    }
    let mut owner_of_vertex: std::collections::HashMap<u32, usize> =
        std::collections::HashMap::new();
    for (triangle, corners) in indices.chunks_exact(3).enumerate() {
        for vertex in corners {
            match owner_of_vertex.get(vertex) {
                Some(&other) => {
                    let (a, b) = (root(&mut parent, triangle), root(&mut parent, other));
                    if a != b {
                        parent[a] = b;
                    }
                }
                None => {
                    owner_of_vertex.insert(*vertex, triangle);
                }
            }
        }
    }
    let mut votes: std::collections::HashMap<usize, std::collections::HashMap<i64, usize>> =
        std::collections::HashMap::new();
    for (triangle, tag) in tags.iter().enumerate() {
        let face = root(&mut parent, triangle);
        *votes.entry(face).or_default().entry(*tag).or_default() += 1;
    }
    let winner: std::collections::HashMap<usize, i64> = votes
        .into_iter()
        .map(|(face, counts)| {
            let tag = counts
                .into_iter()
                .max_by(|a, b| a.1.cmp(&b.1).then(b.0.cmp(&a.0)))
                .map_or(-1, |(tag, _)| tag);
            (face, tag)
        })
        .collect();
    let mut runs: Vec<(i64, usize)> = Vec::new();
    for triangle in 0..triangles {
        let face = root(&mut parent, triangle);
        let tag = winner.get(&face).copied().unwrap_or(-1);
        match runs.last_mut() {
            Some((part, count)) if *part == tag => *count += 1,
            _ => runs.push((tag, 1)),
        }
    }
    Some(PartRuns {
        names: parts.names,
        runs,
    })
}

/// The prompt that asks for a multi-part script again, as a plan.
#[must_use]
pub fn plan_request_prompt(base_prompt: &str, count: usize, previous: &str) -> String {
    let previous: String = previous.chars().take(40_000).collect();
    format!(
        "{base_prompt}\n\nYOUR PREVIOUS ANSWER WROTE ONE SCRIPT FOR {count} PARTS. A design of three or more parts must be an assembly plan, so that each part is built and checked on its own. Rewrite it as one ```json block holding {{\"assembly_plan\":{{...}}}}: one part per component, each with its complete spec (every agreed dimension, bore, hole, thread and taper), its features, and where it sits on an earlier part. Keep every agreed value; do not add a dimension the user did not agree.\nPREVIOUS ANSWER:\n{previous}"
    )
}

// ---------------------------------------------------------------------------
// The self-check after the build
// ---------------------------------------------------------------------------

/// The most parts one self-check review may name.
pub const MAX_REVIEW_FIXES: usize = 4;

/// The most parts one self-check sends back in all: the review's parts and
/// the parts the fit check found colliding.
pub const MAX_SELF_CHECK_FIXES: usize = 6;

/// The box `turned` came from before `rotate` turned it: the reverse turn,
/// Z first, then Y, then X.
fn unrotated(turned: Aabb, rotate: [f64; 3]) -> Aabb {
    let back = |point: [f64; 3]| {
        let point = rotate_point(point, [0.0, 0.0, -rotate[2]]);
        let point = rotate_point(point, [0.0, -rotate[1], 0.0]);
        rotate_point(point, [-rotate[0], 0.0, 0.0])
    };
    let mut out = Aabb {
        min: [f64::INFINITY; 3],
        max: [f64::NEG_INFINITY; 3],
    };
    for corner in 0..8 {
        let point = back([
            if corner & 1 == 0 {
                turned.min[0]
            } else {
                turned.max[0]
            },
            if corner & 2 == 0 {
                turned.min[1]
            } else {
                turned.max[1]
            },
            if corner & 4 == 0 {
                turned.min[2]
            } else {
                turned.max[2]
            },
        ]);
        for (axis, value) in point.into_iter().enumerate() {
            out.min[axis] = out.min[axis].min(value);
            out.max[axis] = out.max[axis].max(value);
        }
    }
    out
}

/// The parts the fit check found colliding, each with what to change.
///
/// When the later part of a pair is placed `in` the earlier one (a pin
/// through a hole), only the earlier part goes back: it lacks the hole.
/// Otherwise the boxes cannot say which part is wrong, so both go back,
/// each told where the other really sits in its own coordinates (from the
/// parts as built) and to keep its steps when it already matches its spec;
/// the rebuild is kept only when it collides no more. A part in several
/// collisions gets all of them in one problem. `geometry` is oriented (see
/// [`oriented`]).
#[must_use]
pub fn collision_fixes(
    plan: &AssemblyPlan,
    geometry: &[PartGeometry],
    translations: &[[f64; 3]],
) -> Vec<(usize, String)> {
    let names: Vec<String> = plan.parts.iter().map(|part| part.name.clone()).collect();
    let mut out: Vec<(usize, String)> = Vec::new();
    for result in named_fit_results(&names, &plan.fuse, geometry, translations) {
        if result.kind != "overlap" {
            continue;
        }
        let (Some(a), Some(b)) = (
            names.iter().position(|name| *name == result.parts[0]),
            names.iter().position(|name| *name == result.parts[1]),
        ) else {
            continue;
        };
        let (earlier, later) = (a.min(b), a.max(b));
        let through = matches!(
            &plan.parts[later].place,
            Placement::In { parent, .. } if *parent == names[earlier]
        );
        let targets: &[(usize, usize)] = if through {
            &[(earlier, later)]
        } else {
            &[(later, earlier), (earlier, later)]
        };
        for &(target, other) in targets {
            let other_placed = geometry[other].bounds.shifted(translations[other]);
            let relative = other_placed.shifted(translations[target].map(|value| -value));
            let local = unrotated(relative, plan.parts[target].rotate);
            let change = if through {
                format!(
                    "'{other}' passes through '{target}', so give '{target}' the hole or bore '{other}' needs there, with the clearance the spec states.",
                    other = names[other],
                    target = names[target]
                )
            } else {
                format!(
                    "One of the two is wrong: if the spec of '{target}' gives it a hole, bore, slot or recess where '{other}' sits, add it; if '{target}' is larger than its spec, make it the spec size; if '{target}' already matches its spec exactly, answer the same steps unchanged.",
                    other = names[other],
                    target = names[target]
                )
            };
            let problem = format!(
                "{} In the own coordinates of '{}' (as you build it), '{}' occupies {}. {change}",
                result.message,
                names[target],
                names[other],
                box_text(Some(local)),
            );
            if let Some((_, seen)) = out.iter_mut().find(|(index, _)| *index == target) {
                if seen.chars().count() < 1_500 {
                    seen.push_str(" Also: ");
                    seen.push_str(&problem);
                }
            } else if out.len() < MAX_SELF_CHECK_FIXES {
                out.push((target, problem));
            }
        }
    }
    out
}

/// How many pairs of parts the fit check finds colliding. `geometry` is
/// oriented (see [`oriented`]).
#[must_use]
pub fn collision_count(
    plan: &AssemblyPlan,
    geometry: &[PartGeometry],
    translations: &[[f64; 3]],
) -> usize {
    let names: Vec<String> = plan.parts.iter().map(|part| part.name.clone()).collect();
    named_fit_results(&names, &plan.fuse, geometry, translations)
        .iter()
        .filter(|result| result.kind == "overlap")
        .count()
}

/// The instruction of the self-check call.
pub const ASSEMBLY_REVIEW_INSTRUCTION: &str = r#"You are Dawn CAD, checking an assembly that was just built part by part. Below are the agreed plan and the parts as built: each part's box in the assembly (from its own script), the features its steps have, and the fit check. Compare every part with its spec and its place in the plan: its size, its features, where it sits, and whether it collides with or fits its neighbours.

Answer with exactly one fenced ```json block. If everything matches, answer {"review":{"ok":true}}. Otherwise answer {"review":{"fix":[{"part":"<part name>","problem":"<what is wrong, with the numbers, and what the spec says>"}]}}, at most 4 parts, naming only problems you can point to in the numbers below and that rebuilding that one part fixes. A part's box includes everything it has, so a flange or head makes the box wider than the body under it."#;

/// The prompt of the self-check call.
#[must_use]
pub fn review_prompt(
    plan: &AssemblyPlan,
    components: &[Value],
    translations: &[[f64; 3]],
    notes: &[String],
    request: &str,
) -> String {
    let mut lines = vec![
        ASSEMBLY_REVIEW_INSTRUCTION.to_owned(),
        String::new(),
        format!("ASSEMBLY: {}", plan.summary),
        "PLAN:".to_owned(),
    ];
    for part in &plan.parts {
        lines.push(format!(
            "- {} ({}); features: {}; spec: {}",
            part.name,
            part_place_text(part),
            if part.features.is_empty() {
                "none".to_owned()
            } else {
                part.features.join(", ")
            },
            part.spec
        ));
    }
    lines.push("AS BUILT:".to_owned());
    for ((part, component), translation) in plan.parts.iter().zip(components).zip(translations) {
        let shape = part_geometry(component)
            .map(|shape| shape.bounds.rotated(part.rotate).shifted(*translation));
        let present = present_features(component);
        let size = shape.map_or_else(
            || "no readable shape".to_owned(),
            |b| {
                format!(
                    "x {:.1}..{:.1}, y {:.1}..{:.1}, z {:.1}..{:.1} mm",
                    b.min[0], b.max[0], b.min[1], b.max[1], b.min[2], b.max[2]
                )
            },
        );
        lines.push(format!(
            "- {}: {size}; features present: {}; steps: {}",
            part.name,
            if present.is_empty() {
                "none".to_owned()
            } else {
                present.join(", ")
            },
            component
                .get("steps")
                .map_or_else(String::new, Value::to_string)
        ));
    }
    lines.push(if notes.is_empty() {
        "FIT CHECK: no overlap or tight fit found.".to_owned()
    } else {
        format!("FIT CHECK: {}", notes.join(" "))
    });
    lines.push(String::new());
    lines.push("THE USER'S LATEST MESSAGE:".to_owned());
    lines.push(request.trim().to_owned());
    lines.join("\n")
}

/// The parts a self-check reply sends back, with their problems.
///
/// `None` when the reply holds no readable review (nothing is claimed);
/// `Some(empty)` when the review says everything matches. A review naming no
/// known part sends nothing back: the self-check can only ever improve a
/// built assembly, never block it.
#[must_use]
pub fn review_fixes(reply: &str, plan: &AssemblyPlan) -> Option<Vec<(usize, String)>> {
    let block = crate::chat_design::extract_design_json_block(reply)?;
    let value = serde_json::from_str::<Value>(&block).ok()?;
    let review = value.get("review")?;
    let Some(fixes) = review.get("fix").and_then(Value::as_array) else {
        return (review.get("ok").and_then(Value::as_bool) == Some(true)).then(Vec::new);
    };
    let mut out: Vec<(usize, String)> = Vec::new();
    for fix in fixes {
        let (Some(name), Some(problem)) = (
            fix.get("part").and_then(Value::as_str),
            fix.get("problem").and_then(Value::as_str),
        ) else {
            continue;
        };
        let Some(index) = plan.parts.iter().position(|part| part.name == name) else {
            continue;
        };
        let problem = problem.trim();
        if problem.is_empty() || out.iter().any(|(seen, _)| *seen == index) {
            continue;
        }
        out.push((index, problem.chars().take(600).collect()));
        if out.len() >= MAX_REVIEW_FIXES {
            break;
        }
    }
    (!out.is_empty()).then_some(out)
}

/// The plan features a component's steps actually build.
#[must_use]
pub fn present_features(component: &Value) -> Vec<String> {
    let all: Vec<String> = PLAN_FEATURES
        .iter()
        .map(|feature| (*feature).to_owned())
        .collect();
    let missing = missing_features(component, &all);
    all.into_iter()
        .filter(|feature| !missing.contains(feature))
        .collect()
}

fn pair_note(
    a_name: &str,
    a: &PartGeometry,
    b_name: &str,
    b: &PartGeometry,
) -> Option<(&'static str, Option<Aabb>, String)> {
    let mut tight = None;
    for (index_a, solid_a) in a.solids.iter().enumerate() {
        for (index_b, solid_b) in b.solids.iter().enumerate() {
            let Some(overlap) = solid_a.intersection(*solid_b) else {
                continue;
            };
            let through_a = fit(&a.holes, index_a, solid_b, &overlap);
            let through_b = fit(&b.holes, index_b, solid_a, &overlap);
            match (through_a, through_b) {
                (Some(Fit::Clear), _) | (_, Some(Fit::Clear)) => {}
                (Some(Fit::Tight(hole, size)), _) => {
                    tight.get_or_insert_with(|| {
                        ("tight_fit", None, tight_note(b_name, a_name, hole, size))
                    });
                }
                (_, Some(Fit::Tight(hole, size))) => {
                    tight.get_or_insert_with(|| {
                        ("tight_fit", None, tight_note(a_name, b_name, hole, size))
                    });
                }
                (None, None) => {
                    return Some((
                        "overlap",
                        Some(overlap),
                        format!(
                            "'{a_name}' and '{b_name}' overlap at x {:.1}..{:.1}, y {:.1}..{:.1}, z {:.1}..{:.1} mm, and neither has a hole there for the other to pass through.",
                            overlap.min[0],
                            overlap.max[0],
                            overlap.min[1],
                            overlap.max[1],
                            overlap.min[2],
                            overlap.max[2]
                        ),
                    ));
                }
            }
        }
    }
    tight
}

fn tight_note(inner: &str, outer: &str, hole: f64, size: f64) -> String {
    format!(
        "'{inner}' passes through a hole in '{outer}' with no clearance ({size:.2} mm in {hole:.2} mm), so the two touch."
    )
}

enum Fit {
    Clear,
    /// The hole width and the passing part's width.
    Tight(f64, f64),
}

/// Whether a hole explains `solid` intruding over `overlap`.
fn fit(holes: &[Hole], owner: usize, solid: &Aabb, overlap: &Aabb) -> Option<Fit> {
    let mut best: Option<Fit> = None;
    for hole in holes
        .iter()
        .filter(|hole| hole.owner.is_none_or(|own| own == owner))
    {
        let along = hole.axis;
        if hole.space.min[along] > overlap.min[along] + TOUCH_MM
            || hole.space.max[along] < overlap.max[along] - TOUCH_MM
        {
            continue;
        }
        let mut contains = true;
        let mut gap = f64::INFINITY;
        let mut sizes = (0.0, 0.0);
        for axis in 0..3 {
            if axis == along {
                continue;
            }
            let low = solid.min[axis] - hole.space.min[axis];
            let high = hole.space.max[axis] - solid.max[axis];
            if low < -TOUCH_MM || high < -TOUCH_MM {
                contains = false;
                break;
            }
            if low.min(high) < gap {
                gap = low.min(high);
                sizes = (
                    hole.space.max[axis] - hole.space.min[axis],
                    solid.max[axis] - solid.min[axis],
                );
            }
        }
        if !contains {
            continue;
        }
        if gap > CLEARANCE_MM {
            return Some(Fit::Clear);
        }
        best = Some(Fit::Tight(sizes.0, sizes.1));
    }
    best
}

/// The DesignIntent of the placed assembly.
#[must_use]
pub fn assembled_intent(
    plan: &AssemblyPlan,
    components: &[Value],
    translations: &[[f64; 3]],
) -> Value {
    let mut assembly: Vec<Value> = plan
        .parts
        .iter()
        .zip(translations)
        .map(|(part, [x, y, z])| {
            let mut step = json!({"op": "place", "component": part.name, "x": round(*x), "y": round(*y), "z": round(*z)});
            for (key, angle) in ["rx", "ry", "rz"].into_iter().zip(part.rotate) {
                if angle != 0.0 {
                    step[key] = json!(angle);
                }
            }
            step
        })
        .collect();
    for group in &plan.fuse {
        assembly.push(json!({"op": "fuse", "components": group}));
    }
    let mut script = Map::new();
    script.insert("summary".to_owned(), Value::String(plan.summary.clone()));
    script.insert("components".to_owned(), Value::Array(components.to_vec()));
    script.insert("assembly".to_owned(), Value::Array(assembly));
    let mut intent = Map::new();
    intent.insert("script".to_owned(), Value::Object(script));
    if let Some(material) = &plan.material {
        intent.insert("material".to_owned(), Value::String(material.clone()));
    }
    intent.insert(
        "label".to_owned(),
        Value::String(short_label(&plan.summary)),
    );
    Value::Object(intent)
}

/// The summary's first sentence, cut at a word to fit the label bound.
fn short_label(summary: &str) -> String {
    let sentence = summary.split(['.', ';']).next().unwrap_or(summary).trim();
    let sentence = if sentence.is_empty() {
        summary.trim()
    } else {
        sentence
    };
    if sentence.chars().count() <= MAX_LABEL_CHARS {
        return sentence.to_owned();
    }
    let mut label = String::new();
    for word in sentence.split_whitespace() {
        if label.chars().count() + word.chars().count() + 1 > MAX_LABEL_CHARS {
            break;
        }
        if !label.is_empty() {
            label.push(' ');
        }
        label.push_str(word);
    }
    label
}

/// The DesignIntent's own label bound.
const MAX_LABEL_CHARS: usize = 120;

/// Round a coordinate to a micrometre so float noise never reaches the
/// design identity.
fn round(value: f64) -> f64 {
    let rounded = (value * 1_000.0).round() / 1_000.0;
    if rounded == 0.0 { 0.0 } else { rounded }
}

// ---------------------------------------------------------------------------
// Standard mechanisms
// ---------------------------------------------------------------------------

/// One standard mechanism: the words that name it and its usual parts.
pub struct Mechanism {
    /// Lower-case phrases that name the mechanism in a conversation.
    pub names: &'static [&'static str],
    /// The usual parts and typical starting proportions.
    pub reference: &'static str,
}

/// The standard machine-drawing assemblies the chat can propose in full.
///
/// Each entry lists the parts the mechanism normally has and typical
/// starting proportions from machine-drawing practice. They are offered to
/// the user as suggestions; nothing is built from them until it is agreed.
pub const MECHANISMS: &[Mechanism] = &[
    Mechanism {
        names: &["screw jack", "jack screw", "lifting jack", "bottle jack"],
        reference: "Screw jack (D = nominal screw diameter): 1 body, cast iron: hollow, a wide foot flange (about 3.5-4D across) tapering to a top about 1.7-2D across, height about 5-6D, bored to take the nut. 2 nut, gunmetal or bronze: pressed into the top of the body bore, with a flange resting on the body top, length about 1.5-2D, internal square or ACME thread. 3 screw, mild steel: square-threaded shank (pitch about D/5) through the nut, with a head about 1.7D across carrying two cross holes at 90 degrees for the tommy bar. 4 cup (load cap), cast steel: sits on the screw head and is free to turn, about 1.7D across. 5 washer and 6 set screw: hold the cup on the head. 7 tommy bar, mild steel: rod about 0.3D across and 7D long through a head cross hole.",
    },
    Mechanism {
        names: &[
            "machine vice",
            "machine vise",
            "bench vice",
            "bench vise",
            "vice",
            "vise",
        ],
        reference: "Machine vice: 1 base with fixed jaw, cast iron, with slots or lugs for bolting down; 2 movable jaw sliding on the base guideways; 3 jaw plates (two, hardened steel) screwed to both jaws; 4 square-threaded spindle (screw) turned by 5 a handle bar through its end; 6 nut fixed under the movable jaw (or in the base); 7 clamping plates under the base rails holding the movable jaw down; 8 screws for the jaw plates and clamping plates; a collar or pin retaining the spindle.",
    },
    Mechanism {
        names: &["flange coupling", "flanged coupling", "protected coupling"],
        reference: "Flanged coupling (d = shaft diameter): two cast-iron flanges, each a hub about 2d across and 1.5d long keyed to its shaft, flange about 4d across; one flange has a spigot that locates in a recess of the other; bolts (usually 4 or 6) on a pitch circle about 3d; a protective rim around the bolt heads on the protected type; two keys (width about d/4).",
    },
    Mechanism {
        names: &[
            "plummer block",
            "pillow block",
            "bearing block",
            "pedestal bearing",
        ],
        reference: "Plummer (pillow) block (d = shaft diameter): 1 body (base) with a sole plate and two bolt holes or slots, cast iron; 2 cap over the bearing, cast iron; 3 split brasses (bushes, two halves) with collars, bore d; 4 bolts (two) through cap and body with 5 nuts and lock nuts; 6 a lubricator or oil hole in the cap; overall length about 5-6d, centre height about 1.2-1.5d.",
    },
    Mechanism {
        names: &["knuckle joint"],
        reference: "Knuckle joint (d = rod diameter): 1 fork end with two eyes, 2 single eye end, both forged from the rods; 3 pin through all three eyes, diameter about d; 4 collar on the pin and 5 a taper pin through the collar; eye outer diameter about 2d, eye thickness about 1.25d, fork eyes about 0.75d each.",
    },
    Mechanism {
        names: &[
            "cotter joint",
            "socket and spigot",
            "spigot and socket",
            "sleeve and cotter",
            "gib and cotter",
        ],
        reference: "Cotter joint (d = rod diameter): 1 socket end with a bore for the spigot and an outer collar; 2 spigot end with a collar; 3 cotter, a tapered flat wedge (taper about 1 in 30) through slots in both; for the gib-and-cotter type, a gib beside the cotter in a strap end.",
    },
    Mechanism {
        names: &["stuffing box", "gland and stuffing"],
        reference: "Stuffing box (d = rod diameter): 1 body with a flange (two stud holes) and a bore for the packing; 2 neck bush at the bottom of the bore; 3 gland that presses the packing, with its own flange; 4 studs (two) and 5 nuts clamping the gland to the body; packing space about d/4 radially.",
    },
    Mechanism {
        names: &["tailstock", "tail stock"],
        reference: "Lathe tailstock: 1 body sitting on the lathe bed, cast iron; 2 barrel (quill) sliding in the body bore, with a Morse-taper bore for 3 the dead centre; 4 screw and 5 nut moving the barrel, turned by 6 a hand wheel with handle; 7 a clamping lever or bolt locking the barrel; 8 a key or feather stopping the barrel from turning.",
    },
];

/// Whether `phrase` appears in `text` as whole words ("vice" is not in
/// "advice").
fn contains_words(text: &str, phrase: &str) -> bool {
    let mut from = 0;
    while let Some(found) = text[from..].find(phrase) {
        let start = from + found;
        let end = start + phrase.len();
        let before = text[..start].chars().next_back();
        let after = text[end..].chars().next();
        if !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric) {
            return true;
        }
        from = end;
    }
    false
}

/// The reference section for every standard mechanism the conversation names.
#[must_use]
pub fn mechanism_reference(texts: &[&str]) -> Option<String> {
    let folded: String = texts
        .iter()
        .map(|text| text.to_lowercase())
        .collect::<Vec<_>>()
        .join(" \n ")
        + " ";
    let found: Vec<&str> = MECHANISMS
        .iter()
        .filter(|mechanism| {
            mechanism
                .names
                .iter()
                .any(|name| contains_words(&folded, name))
        })
        .map(|mechanism| mechanism.reference)
        .collect();
    if found.is_empty() {
        return None;
    }
    Some(format!(
        "STANDARD PARTS REFERENCE (what this mechanism usually has, with typical starting proportions from machine-drawing practice; offer the missing parts and these proportions to the user as suggestions, and build only what the user agrees):\n{}",
        found.join("\n")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jack_plan() -> AssemblyPlan {
        parse_plan(&json!({
            "summary": "screw jack",
            "parts": [
                {"name": "body", "spec": "tapered body", "features": ["taper", "hole"], "place": {"at": [0, 0, 0]}},
                {"name": "nut", "spec": "bronze nut", "features": ["hole"], "place": {"on": "body", "face": "top", "inset": 20}},
                {"name": "screw", "spec": "screw", "features": ["thread"], "place": {"on": "nut", "face": "top", "inset": 120}}
            ]
        }))
        .expect("plan")
    }

    #[test]
    fn a_plan_is_parsed_from_the_reply_block() {
        let reply = "Here is the plan.\n```json\n{\"assembly_plan\":{\"summary\":\"jack\",\"parts\":[{\"name\":\"a\",\"spec\":\"s\"},{\"name\":\"b\",\"spec\":\"s\",\"place\":{\"on\":\"a\"}},{\"name\":\"c\",\"spec\":\"s\",\"place\":{\"on\":\"b\",\"face\":\"bottom\"}}]}}\n```";
        let plan = plan_in_reply(reply).expect("a plan").expect("valid");
        assert_eq!(plan.parts.len(), 3);
        assert_eq!(plan.parts[0].place, Placement::At([0.0; 3]));
        assert!(matches!(
            &plan.parts[2].place,
            Placement::On {
                face: Face::Bottom,
                ..
            }
        ));
        assert!(plan_in_reply("```json\n{\"script\":{}}\n```").is_none());
    }

    #[test]
    fn a_plan_round_trips_through_its_json() {
        let plan = parse_plan(&json!({"summary": "jack", "material": "steel", "parts": [
            {"name": "body", "spec": "tapered body", "features": ["taper", "hole"], "place": {"at": [0, 0, 0]}},
            {"name": "nut", "spec": "flanged nut", "place": {"on": "body", "face": "top", "inset": 5, "offset": [1, 2, 3]}},
            {"name": "bar", "spec": "tommy bar", "place": {"in": "nut", "centre": [0, 0, 20]}}
        ], "fuse": [["body", "nut"]]}))
        .expect("a valid plan");
        let again = parse_plan(&plan_json(&plan)).expect("the stored plan parses");
        assert_eq!(again, plan);
    }

    #[test]
    fn big_plans_and_long_prose_are_accepted() {
        // The failing turn of 2026-11-11: a 24-part plan with a long summary
        // was refused twice. Both are fine now; only the 64-part cap holds.
        let parts = |count: usize| -> Value {
            Value::Array(
                (0..count)
                    .map(|index| {
                        if index == 0 {
                            json!({"name": "p0", "spec": "base"})
                        } else {
                            json!({"name": format!("p{index}"), "spec": "part", "place": {"on": "p0"}})
                        }
                    })
                    .collect(),
            )
        };
        let long = "a five tonne screw jack with a cast body, ".repeat(20);
        let plan = parse_plan(&json!({"summary": long, "material": "grey cast iron EN-GJL-250 for the body and C45 steel for the screw and the nut", "parts": parts(24)}))
            .expect("24 parts and long prose are accepted");
        assert_eq!(plan.parts.len(), 24);
        assert!(plan.summary.chars().count() <= MAX_PLAN_SUMMARY_CHARS);
        assert!(long.starts_with(&plan.summary));
        assert!(!plan.summary.ends_with([',', ' ']));
        assert!(
            long[plan.summary.len()..].starts_with([',', ' ']),
            "cut at a word"
        );
        assert!(
            plan.material
                .as_deref()
                .is_some_and(|m| m.chars().count() <= MAX_PLAN_MATERIAL_CHARS)
        );
        let error = parse_plan(&json!({"summary": "x", "parts": parts(65)})).unwrap_err();
        assert!(error.contains("not 65"));
        assert!(
            parse_plan(&json!({"summary": "  ", "parts": parts(3)}))
                .unwrap_err()
                .contains("summary")
        );
    }

    #[test]
    fn plan_rules_name_the_problem() {
        let base = |parts: Value| parse_plan(&json!({"summary": "x", "parts": parts})).unwrap_err();
        assert!(base(json!([{"name": "a", "spec": "s"}])).contains("3 to 64 parts"));
        assert!(
            base(json!([{"name": "a", "spec": "s"}, {"name": "b", "spec": "s", "place": {"on": "c"}}, {"name": "c", "spec": "s", "place": {"on": "a"}}]))
                .contains("not an earlier part")
        );
        assert!(
            base(json!([{"name": "a", "spec": "s", "features": ["knurl"]}, {"name": "b", "spec": "s", "place": {"on": "a"}}, {"name": "c", "spec": "s", "place": {"on": "a"}}]))
                .contains("unknown feature 'knurl'")
        );
        assert!(
            base(json!([{"name": "a", "spec": "s"}, {"name": "a", "spec": "s", "place": {"on": "a"}}, {"name": "c", "spec": "s", "place": {"on": "a"}}]))
                .contains("two parts are named 'a'")
        );
    }

    #[test]
    fn revision_prompt_includes_rules_component_and_request() {
        let intent = json!({"script": {"summary": "test assembly", "components": [{"name":"shaft", "steps": []}]}});
        let prompt = part_revision_prompt(&intent, "shaft", "make it wider");
        assert!(prompt.contains(ASSEMBLY_PART_INSTRUCTION));
        assert!(prompt.contains("CURRENT COMPONENT:"));
        assert!(prompt.contains("make it wider"));
    }

    #[test]
    fn impact_filters_invalid_and_caps_results() {
        let names: Vec<String> = (0..12).map(|i| format!("part{i}")).collect();
        let mut rows = vec![
            json!({"part":"unknown","change":"x","reason":"y"}),
            json!({"part":"part0","change":"x","reason":"y"}),
        ];
        rows.extend((1..12).map(|i| json!({"part":format!("part{i}"),"change":"x","reason":"y"})));
        rows.insert(3, json!({"part":"part1","change":"x","reason":"y"}));
        let reply = format!("```json\n{}\n```", json!({"suggestions":rows}));
        let result = impact_suggestions(&reply, &names, &["part0".to_owned()]);
        assert_eq!(result.len(), 8);
        assert_eq!(result[0].part, "part1");
        assert!(
            !result
                .iter()
                .any(|s| s.part == "part0" || s.part == "unknown")
        );
    }

    #[test]
    fn the_part_prompt_carries_the_spec_features_and_neighbours() {
        let plan = jack_plan();
        let prompt = part_prompt(&plan, 1, "build it");
        assert!(prompt.starts_with(ASSEMBLY_PART_INSTRUCTION));
        assert!(prompt.contains("BUILD THIS PART NOW: nut"));
        assert!(prompt.contains("REQUIRED FEATURES: hole or bore (a pocket)"));
        assert!(
            prompt.contains("IT IS PLACED: centred on the top face of body, sunk 20 mm into it.")
        );
        assert!(prompt.contains("PARTS PLACED ON IT: screw"));
    }

    #[test]
    fn a_part_reply_is_read_in_every_equivalent_shape() {
        let steps = json!([{"op": "sketch", "diameter": 10}, {"op": "extrude", "length": 5}]);
        for reply in [
            json!({"component": {"name": "x", "steps": steps}}),
            json!({"name": "x", "steps": steps}),
            json!({"components": [{"name": "x", "steps": steps}]}),
            json!({"script": {"summary": "s", "components": [{"name": "x", "steps": steps}]}}),
        ] {
            let text = format!("```json\n{reply}\n```");
            let component = part_component(&text, "nut").expect("component");
            assert_eq!(component["name"], "nut");
        }
        assert!(
            part_component("I need the pitch.", "nut")
                .unwrap_err()
                .contains("I need the pitch.")
        );
    }

    #[test]
    fn the_feature_check_reads_the_steps() {
        let component = json!({"name": "head", "steps": [
            {"op": "sketch", "plane": "XZ", "profile": "polygon", "points": [[0, 0], [20, 0], [10, 30], [0, 30]]},
            {"op": "revolve"},
            {"op": "sketch", "plane": "YZ", "profile": "circle", "diameter": 8, "y": 15},
            {"op": "pocket"}
        ]});
        let wanted: Vec<String> = ["taper", "cross_hole", "hole", "thread", "polygon"]
            .iter()
            .map(|s| (*s).to_owned())
            .collect();
        assert_eq!(
            missing_features(&component, &wanted),
            vec!["thread".to_owned()]
        );
    }

    #[test]
    fn revolved_shock_has_cross_holes_on_its_profile_plane() {
        let component = json!({"steps": [
            {"op":"sketch", "plane":"XZ", "profile":"polygon", "points": [[0,0],[15,0],[15,45],[22,45],[22,107],[33,107],[33,117],[22,117],[22,170],[6.25,170],[6.25,277],[33,277],[33,285],[15,285],[15,315],[0,315]]},
            {"op":"revolve"},
            {"op":"sketch", "plane":"XZ", "profile":"circle", "diameter":8, "y":15}, {"op":"pocket"},
            {"op":"sketch", "plane":"XZ", "profile":"circle", "diameter":8, "y":300}, {"op":"pocket"}
        ]});
        assert!(missing_features(&component, &["cross_hole".to_owned()]).is_empty());
    }

    #[test]
    fn the_analytic_box_follows_the_plane_rules() {
        let body = json!({"steps": [
            {"op": "sketch", "plane": "XZ", "profile": "polygon", "points": [[15, 0], [40, 0], [20, 100], [15, 100]]},
            {"op": "revolve"}
        ]});
        let geometry = part_geometry(&body).expect("geometry");
        assert_eq!(
            geometry.bounds,
            Aabb {
                min: [-40.0, -40.0, 0.0],
                max: [40.0, 40.0, 100.0]
            }
        );
        assert_eq!(
            geometry.holes.len(),
            1,
            "the profile leaves a 15 mm radius bore"
        );
        let plate = json!({"steps": [
            {"op": "sketch", "plane": "XZ", "profile": "rectangle", "width": 10, "height": 4},
            {"op": "extrude", "length": 3}
        ]});
        assert_eq!(
            part_geometry(&plate).unwrap().bounds,
            Aabb {
                min: [0.0, -3.0, 0.0],
                max: [10.0, 0.0, 4.0]
            }
        );
    }

    fn cylinder(diameter: f64, length: f64, bore: Option<f64>) -> Value {
        let mut steps = vec![
            json!({"op": "sketch", "profile": "circle", "diameter": diameter}),
            json!({"op": "extrude", "length": length}),
        ];
        if let Some(bore) = bore {
            steps.push(json!({"op": "sketch", "profile": "circle", "diameter": bore}));
            steps.push(json!({"op": "pocket"}));
        }
        json!({"steps": steps})
    }

    #[test]
    fn the_layout_stacks_on_faces_and_the_overlap_check_reads_holes() {
        let plan = jack_plan();
        let geometry = vec![
            part_geometry(&cylinder(80.0, 100.0, Some(52.0))).unwrap(),
            part_geometry(&cylinder(50.0, 40.0, Some(31.0))).unwrap(),
            part_geometry(&cylinder(30.0, 200.0, None)).unwrap(),
        ];
        let translations = layout(&plan, &geometry);
        assert_eq!(translations[0], [0.0, 0.0, 0.0]);
        assert_eq!(
            translations[1],
            [0.0, 0.0, 80.0],
            "nut sunk 20 mm into the 100 mm body"
        );
        assert_eq!(
            translations[2],
            [0.0, 0.0, 0.0],
            "screw bottom 120 mm below the nut top"
        );
        assert!(overlap_notes(&plan, &geometry, &translations).is_empty());

        // A screw as wide as the nut bore touches it.
        let tight = vec![
            geometry[0].clone(),
            part_geometry(&cylinder(50.0, 40.0, Some(30.0))).unwrap(),
            geometry[2].clone(),
        ];
        let notes = overlap_notes(&plan, &tight, &layout(&plan, &tight));
        assert_eq!(notes.len(), 1, "{notes:?}");
        assert!(notes[0].contains("'screw' passes through a hole in 'nut' with no clearance"));

        // A nut with no bore collides with the screw.
        let blocked = vec![
            geometry[0].clone(),
            part_geometry(&cylinder(50.0, 40.0, None)).unwrap(),
            geometry[2].clone(),
        ];
        let notes = overlap_notes(&plan, &blocked, &layout(&plan, &blocked));
        assert!(
            notes
                .iter()
                .any(|note| note.contains("'nut' and 'screw' overlap")),
            "{notes:?}"
        );
    }

    #[test]
    fn the_assembled_intent_places_every_part_and_keeps_fuse_groups() {
        let mut plan = jack_plan();
        plan.fuse = vec![vec!["body".to_owned(), "nut".to_owned()]];
        plan.material = Some("steel".to_owned());
        let components = vec![
            json!({"name": "body"}),
            json!({"name": "nut"}),
            json!({"name": "screw"}),
        ];
        let intent = assembled_intent(
            &plan,
            &components,
            &[[0.0; 3], [0.0, 0.0, 80.000_000_1], [1.0, 2.0, 3.0]],
        );
        assert_eq!(intent["material"], "steel");
        let assembly = intent["script"]["assembly"].as_array().unwrap();
        assert_eq!(assembly.len(), 4);
        assert_eq!(assembly[1]["z"], 80.0);
        assert_eq!(assembly[3]["op"], "fuse");
    }

    /// The 2026-11-11 live screw jack, as the model authored it: every part
    /// fits, and only the nut's 52 mm body in the 52 mm bore is tight.
    #[test]
    fn the_live_screw_jack_fits_band_by_band() {
        let plan = parse_plan(&json!({"summary": "screw jack", "parts": [
            {"name": "body", "spec": "s", "place": {"at": [0, 0, 0]}},
            {"name": "nut", "spec": "s", "place": {"on": "body"}},
            {"name": "screw", "spec": "s", "place": {"on": "body"}},
            {"name": "tommy_bar", "spec": "s", "place": {"on": "body"}},
            {"name": "load_cup", "spec": "s", "place": {"on": "body"}}
        ]}))
        .unwrap();
        let parts = [
            json!({"steps": [
                {"op": "sketch", "plane": "XZ", "profile": "polygon", "points": [[0, 0], [75, 0], [75, 15], [55, 15], [40, 200], [0, 200]]},
                {"op": "revolve"},
                {"op": "sketch", "profile": "circle", "diameter": 52}, {"op": "pocket"}]}),
            json!({"steps": [
                {"op": "sketch", "plane": "XZ", "profile": "polygon", "points": [[0, 0], [26, 0], [26, 60], [35, 60], [35, 70], [0, 70]]},
                {"op": "revolve"},
                {"op": "sketch", "profile": "circle", "diameter": 36}, {"op": "pocket"}]}),
            json!({"steps": [
                {"op": "sketch", "plane": "XZ", "profile": "polygon", "points": [[0, 0], [15, 0], [15, 250], [25, 250], [25, 290], [0, 290]]},
                {"op": "revolve"},
                {"op": "helix", "diameter": 30, "pitch": 6, "length": 250},
                {"op": "sketch", "plane": "YZ", "profile": "circle", "diameter": 12, "y": 270}, {"op": "pocket"}]}),
            json!({"steps": [
                {"op": "sketch", "plane": "YZ", "profile": "circle", "diameter": 10},
                {"op": "extrude", "length": 300}]}),
            json!({"steps": [
                {"op": "sketch", "profile": "circle", "diameter": 80},
                {"op": "extrude", "length": 25}]}),
        ];
        let geometry: Vec<PartGeometry> = parts
            .iter()
            .map(|part| part_geometry(part).unwrap())
            .collect();
        let translations = [
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 140.0],
            [0.0, 0.0, 60.0],
            [-150.0, 0.0, 330.0],
            [0.0, 0.0, 350.0],
        ];
        let notes = overlap_notes(&plan, &geometry, &translations);
        assert_eq!(notes.len(), 1, "{notes:?}");
        assert!(
            notes[0].contains("'nut' passes through a hole in 'body' with no clearance"),
            "{notes:?}"
        );
    }

    #[test]
    fn the_review_reply_is_read_strictly() {
        let plan = jack_plan();
        let fix = "```json\n{\"review\":{\"fix\":[{\"part\":\"nut\",\"problem\":\"bore 30 is narrower than the 34.8 mm thread\"},{\"part\":\"ghost\",\"problem\":\"x\"}]}}\n```";
        assert_eq!(
            review_fixes(fix, &plan),
            Some(vec![(
                1,
                "bore 30 is narrower than the 34.8 mm thread".to_owned()
            )])
        );
        assert_eq!(
            review_fixes("```json\n{\"review\":{\"ok\":true}}\n```", &plan),
            Some(Vec::new())
        );
        assert_eq!(review_fixes("looks fine to me", &plan), None);
        assert_eq!(
            review_fixes(
                "```json\n{\"review\":{\"fix\":[{\"part\":\"ghost\",\"problem\":\"x\"}]}}\n```",
                &plan
            ),
            None
        );
    }

    #[test]
    fn a_named_mechanism_brings_its_standard_parts() {
        let reference = mechanism_reference(&["I want a Screw Jack for 5 t"]).expect("screw jack");
        assert!(reference.contains("tommy bar"));
        assert!(reference.contains("STANDARD PARTS REFERENCE"));
        assert!(mechanism_reference(&["any advice on a mounting plate?"]).is_none());
        assert!(
            mechanism_reference(&["a bench vice, please"])
                .unwrap()
                .contains("Machine vice")
        );
    }

    /// The user's 2026-11-11 05:40 build, a one-script screw jack: the fit
    /// check names both collisions that "verified" hid.
    #[test]
    fn the_fit_check_runs_on_a_plain_multi_part_script() {
        let intent = json!({"script": {"summary": "jack", "components": [
            {"name": "base", "steps": [{"op": "sketch", "plane": "XY", "profile": "rectangle", "width": 140, "height": 140, "x": -70, "y": -70}, {"op": "extrude", "length": 15}]},
            {"name": "nut_body", "steps": [{"op": "sketch", "plane": "XY", "profile": "circle", "diameter": 90}, {"op": "extrude", "length": 60}, {"op": "sketch", "plane": "XY", "profile": "circle", "diameter": 56}, {"op": "pocket"}]},
            {"name": "screw", "steps": [{"op": "sketch", "plane": "XY", "profile": "circle", "diameter": 50}, {"op": "extrude", "length": 600}, {"op": "helix", "diameter": 50, "pitch": 8, "length": 600}]},
            {"name": "top_pad", "steps": [{"op": "sketch", "plane": "XY", "profile": "circle", "diameter": 70}, {"op": "extrude", "length": 20}]}
        ], "assembly": [
            {"op": "place", "component": "base", "x": 0, "y": 0, "z": 0},
            {"op": "place", "component": "nut_body", "x": 0, "y": 0, "z": 15},
            {"op": "place", "component": "screw", "x": 0, "y": 0, "z": 15},
            {"op": "place", "component": "top_pad", "x": 0, "y": 0, "z": 615}
        ]}});
        assert_eq!(script_component_count(&intent), 4);
        let results = script_fit_results(&intent);
        let collision = results
            .iter()
            .find(|result| result.parts == ["nut_body", "screw"])
            .unwrap();
        assert_eq!(collision.kind, "overlap");
        assert!(collision.region_mm.is_some());
        assert!(
            script_fit_results(&json!({"script": {"components": [{"name": "one"}]}})).is_empty()
        );
        let notes = script_fit_notes(&intent);
        assert!(
            notes
                .iter()
                .any(|note| note.contains("'nut_body' and 'screw' overlap")),
            "{notes:?}"
        );
    }

    /// The 2026-11-11 one-shot 38 mm jack: the tommy bar placed "in" the
    /// screw at its cross-hole centre lands in the hole, and a thread ring
    /// inside the nut is a ring, not a disc that blocks the screw.
    #[test]
    fn a_bar_placed_in_a_hole_centre_and_a_thread_ring_fit() {
        let plan = parse_plan(&json!({"summary": "jack", "parts": [
            {"name": "nut", "spec": "s", "place": {"at": [0, 0, 143]}},
            {"name": "screw", "spec": "s", "place": {"at": [0, 0, 29]}},
            {"name": "tommy_bar", "spec": "s", "place": {"in": "screw", "centre": [0, 0, 209]}}
        ]}))
        .unwrap();
        let parts = [
            json!({"steps": [
                {"op": "sketch", "plane": "XZ", "profile": "polygon", "points": [[19, 0], [30.5, 0], [30.5, 66], [42, 66], [42, 76], [19, 76]]},
                {"op": "revolve"},
                {"op": "helix", "diameter": 38, "pitch": 7, "length": 76}]}),
            json!({"steps": [
                {"op": "sketch", "plane": "XZ", "profile": "polygon", "points": [[0, 0], [16, 0], [16, 190], [32.3, 190], [32.3, 228], [0, 228]]},
                {"op": "revolve"},
                {"op": "helix", "diameter": 32, "pitch": 7, "length": 190},
                {"op": "sketch", "plane": "YZ", "profile": "circle", "diameter": 11.4, "y": 209}, {"op": "pocket"}]}),
            json!({"steps": [
                {"op": "sketch", "plane": "YZ", "profile": "circle", "diameter": 10},
                {"op": "extrude", "length": 133},
                {"op": "sketch", "plane": "YZ", "profile": "circle", "diameter": 10},
                {"op": "extrude", "length": 133, "reversed": true}]}),
        ];
        let geometry: Vec<PartGeometry> = parts
            .iter()
            .map(|part| part_geometry(part).unwrap())
            .collect();
        let translations = layout(&plan, &geometry);
        assert_eq!(
            translations[2],
            [0.0, 0.0, 238.0],
            "the bar centre is the hole centre"
        );
        let notes = overlap_notes(&plan, &geometry, &translations);
        assert!(notes.is_empty(), "{notes:?}");
    }

    #[test]
    fn display_triangles_are_tagged_with_the_part_that_holds_them() {
        let intent = json!({"script": {"components": [
            {"name": "base", "steps": [{"op": "sketch", "profile": "rectangle", "width": 100, "height": 100, "x": -50, "y": -50}, {"op": "extrude", "length": 10}]},
            {"name": "post", "steps": [{"op": "sketch", "profile": "circle", "diameter": 20}, {"op": "extrude", "length": 50}]}
        ], "assembly": [
            {"op": "place", "component": "base"},
            {"op": "place", "component": "post", "z": 10}
        ]}});
        // Two triangles in the base slab, one high on the post, one far away.
        let positions = [
            -40.0, -40.0, 5.0, -30.0, -40.0, 5.0, -40.0, -30.0, 5.0, 30.0, 30.0, 5.0, 40.0, 30.0,
            5.0, 30.0, 40.0, 5.0, 0.0, 0.0, 40.0, 5.0, 0.0, 40.0, 0.0, 5.0, 40.0, 500.0, 500.0,
            500.0, 501.0, 500.0, 500.0, 500.0, 501.0, 500.0,
        ];
        let indices: Vec<u32> = (0..12).collect();
        let runs = triangle_part_runs(&intent, &positions, &indices).expect("multi-part");
        assert_eq!(runs.names, vec!["base".to_owned(), "post".to_owned()]);
        assert_eq!(runs.runs, vec![(0, 2), (1, 1), (-1, 1)]);
        let single = json!({"script": {"components": [{"name": "a", "steps": []}]}});
        assert!(triangle_part_runs(&single, &positions, &indices).is_none());
    }

    fn close(a: [f64; 3], b: [f64; 3]) -> bool {
        (0..3).all(|axis| (a[axis] - b[axis]).abs() < 1e-9)
    }

    #[test]
    fn a_turn_goes_about_x_then_y_then_z() {
        assert!(close(
            rotate_point([0.0, 0.0, 1.0], [90.0, 0.0, 0.0]),
            [0.0, -1.0, 0.0]
        ));
        assert!(close(
            rotate_point([1.0, 0.0, 0.0], [0.0, 90.0, 0.0]),
            [0.0, 0.0, -1.0]
        ));
        assert!(close(
            rotate_point([1.0, 0.0, 0.0], [0.0, 0.0, 90.0]),
            [0.0, 1.0, 0.0]
        ));
        // X first: (x, y, z) -> (x, -z, y); then Z: (x, y, z) -> (-y, x, z).
        assert!(close(
            rotate_point([1.0, 2.0, 3.0], [90.0, 0.0, 90.0]),
            [3.0, 1.0, 2.0]
        ));
        let turned = Aabb {
            min: [0.0, 0.0, 0.0],
            max: [10.0, 20.0, 30.0],
        }
        .rotated([90.0, 0.0, 90.0]);
        assert!(close(turned.min, [0.0, 0.0, 0.0]) && close(turned.max, [30.0, 10.0, 20.0]));
        let back = unrotated(turned, [90.0, 0.0, 90.0]);
        assert!(close(back.min, [0.0, 0.0, 0.0]) && close(back.max, [10.0, 20.0, 30.0]));
    }

    #[test]
    fn a_plan_part_turns_and_the_turn_reaches_the_script() {
        let plan = parse_plan(&json!({"summary": "tilted shock on a plate", "parts": [
            {"name": "plate", "spec": "200 x 200 x 10 mm plate", "place": {"at": [0, 0, 0]}},
            {"name": "shock", "spec": "30 mm rod 250 mm long", "place": {"on": "plate", "face": "top", "rotate": [0, 20, 0]}},
            {"name": "spring", "spec": "coil", "features": ["coil"], "place": {"on": "plate", "face": "top", "offset": [60, 0, 0]}}
        ]}))
        .expect("a plan with a turned part");
        assert_eq!(plan.parts[1].rotate, [0.0, 20.0, 0.0]);
        assert_eq!(parse_plan(&plan_json(&plan)).expect("round trip"), plan);
        assert!(part_place_text(&plan.parts[1]).contains("turned 20 deg about Y"));
        let components = vec![
            json!({"name": "plate", "steps": [
                {"op": "sketch", "profile": "rectangle", "width": 200, "height": 200, "x": -100, "y": -100},
                {"op": "extrude", "length": 10}]}),
            json!({"name": "shock", "steps": [
                {"op": "sketch", "profile": "circle", "diameter": 30},
                {"op": "extrude", "length": 250}]}),
            json!({"name": "spring", "steps": [
                {"op": "coil", "diameter": 50, "width": 8, "pitch": 20, "length": 200}]}),
        ];
        let geometry: Vec<PartGeometry> = components
            .iter()
            .map(|component| part_geometry(component).unwrap())
            .collect();
        assert!(missing_features(&components[2], &["coil".to_owned()]).is_empty());
        assert_eq!(geometry[2].bounds.max, [29.0, 29.0, 200.0]);
        assert_eq!(
            geometry[2].holes[0].space.max[0], 21.0,
            "the spring's open bore"
        );
        let geometry = oriented(&plan, &geometry);
        let translations = layout(&plan, &geometry);
        // The turned rod's lowest corner sits on the plate's top face.
        let placed = geometry[1].bounds.shifted(translations[1]);
        assert!((placed.min[2] - 10.0).abs() < 1e-9, "{placed:?}");
        let intent = assembled_intent(&plan, &components, &translations);
        let steps = intent
            .pointer("/script/assembly")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(steps[1]["ry"], json!(20.0));
        assert!(steps[0].get("ry").is_none() && steps[2].get("rx").is_none());
        // The script's own fit check turns the shock the same way.
        let from_script = placed_parts(&intent).unwrap();
        assert!((from_script.geometry[1].bounds.max[0] - geometry[1].bounds.max[0]).abs() < 1e-9);
    }

    #[test]
    fn a_collision_goes_back_to_the_part_that_needs_the_change() {
        let plan = parse_plan(&json!({"summary": "bracket, stud and cap", "parts": [
            {"name": "bracket", "spec": "50 x 50 x 8 plate", "place": {"at": [0, 0, 0]}},
            {"name": "stud", "spec": "12 mm stud through the bracket", "place": {"in": "bracket", "centre": [0, 0, 4]}},
            {"name": "cap", "spec": "cap on the bracket", "place": {"on": "bracket", "face": "top", "inset": 5}}
        ]}))
        .unwrap();
        let components = [
            json!({"name": "bracket", "steps": [
                {"op": "sketch", "profile": "rectangle", "width": 50, "height": 50, "x": -25, "y": -25},
                {"op": "extrude", "length": 8}]}),
            cylinder(12.0, 30.0, None),
            cylinder(40.0, 10.0, None),
        ];
        let geometry: Vec<PartGeometry> = components
            .iter()
            .map(|component| part_geometry(component).unwrap())
            .collect();
        let geometry = oriented(&plan, &geometry);
        let translations = layout(&plan, &geometry);
        let fixes = collision_fixes(&plan, &geometry, &translations);
        let targets: Vec<usize> = fixes.iter().map(|(index, _)| *index).collect();
        // The stud passes through the bracket, which lacks the hole; the cap
        // sunk into the bracket (and onto the stud's top) could be wrong
        // either way, so both go back, and the bracket gets both problems.
        assert_eq!(targets, vec![0, 2, 1], "{fixes:?}");
        assert!(
            fixes[0]
                .1
                .contains("give 'bracket' the hole or bore 'stud' needs")
        );
        assert!(fixes[0].1.contains("Also: "), "{}", fixes[0].1);
        assert!(fixes[1].1.contains("answer the same steps unchanged"));
        assert_eq!(collision_count(&plan, &geometry, &translations), 3);
        assert!(
            fixes[0]
                .1
                .contains("'stud' occupies x -6.0..6.0, y -6.0..6.0")
        );
        let mut bored = components.to_vec();
        bored[0] = json!({"name": "bracket", "steps": [
            {"op": "sketch", "profile": "rectangle", "width": 50, "height": 50, "x": -25, "y": -25},
            {"op": "extrude", "length": 8},
            {"op": "sketch", "profile": "circle", "diameter": 13},
            {"op": "pocket"}]});
        let geometry: Vec<PartGeometry> = bored
            .iter()
            .map(|component| part_geometry(component).unwrap())
            .collect();
        let translations = layout(&plan, &geometry);
        let fixes = collision_fixes(&plan, &geometry, &translations);
        assert_eq!(
            fixes.iter().map(|(index, _)| *index).collect::<Vec<_>>(),
            vec![2, 0, 1]
        );
        assert_eq!(collision_count(&plan, &geometry, &translations), 2);
    }
}
