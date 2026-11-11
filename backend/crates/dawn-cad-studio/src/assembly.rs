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
/// The most parts a plan may have.
pub const MAX_PLAN_PARTS: usize = 16;
/// The longest spec one part may carry, in characters.
pub const MAX_PART_SPEC_CHARS: usize = 2_000;
/// The longest plan summary, in characters.
pub const MAX_PLAN_SUMMARY_CHARS: usize = 400;
/// The longest material text, the DesignIntent's own bound.
pub const MAX_PLAN_MATERIAL_CHARS: usize = 64;
/// How many part calls run at the same time.
pub const PART_CALL_CONCURRENCY: usize = 8;
/// The most overlap notes one turn reports.
pub const MAX_OVERLAP_NOTES: usize = 8;
/// The features a part may declare. Each one is checked after the part is
/// authored, against the steps it actually has.
pub const PLAN_FEATURES: [&str; 5] = ["thread", "cross_hole", "polygon", "hole", "taper"];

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
    let summary = bounded_text(map.get("summary"), "summary", MAX_PLAN_SUMMARY_CHARS)?;
    let material = match map.get("material") {
        None | Some(Value::Null) => None,
        Some(value) => Some(bounded_text(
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
    Ok(PlanPart {
        name: name.to_owned(),
        spec,
        features,
        place,
    })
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
        if !["at", "on", "face", "inset", "offset"].contains(&key.as_str()) {
            return Err(format!(
                "part '{name}' place has an unknown field '{key}'; use at, or on, face, inset and offset"
            ));
        }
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

Every step is an object whose "op" is exactly one of "sketch", "extrude", "revolve", "pocket" or "helix"; the shape of a sketch goes in its "profile" ("rectangle", "circle" or "polygon"), never in "op". For example, a 50 mm round head 40 mm tall with a 12 mm cross hole 20 mm below its top, and a 30 mm threaded shank below it, is:
{"component":{"name":"screw","steps":[{"op":"sketch","plane":"XY","profile":"circle","diameter":30},{"op":"extrude","length":250},{"op":"helix","diameter":30,"pitch":6,"length":250},{"op":"sketch","plane":"XZ","profile":"polygon","points":[[0,250],[25,250],[25,290],[0,290]]},{"op":"revolve","angle":360},{"op":"sketch","plane":"YZ","profile":"circle","diameter":12,"x":0,"y":270},{"op":"pocket"}]}}

Steps, all in millimetres: sketch a rectangle (width, height; x/y is its lower-left corner), a circle (diameter; x/y is its centre) or a polygon (points: 3 to 64 [x, y] vertices in order, not repeating the first; x/y shifts them) on XY, XZ or YZ; extrude it by length; pocket it, omitting length for through-all or giving length for a finite depth; revolve a rectangle or polygon by angle (default 360); add a helix (diameter, pitch, length) after a solid for an external thread. Each sketch is consumed by the next extrude, revolve or pocket, and the part must end with a solid. A circle is never revolved; extrude it.

Planes: every sketch lies on its plane through the part origin. XY maps (x, y) to (x, y, 0) and extrudes and cuts along +Z; XZ maps (x, y) to (x, 0, y) and extrudes and cuts along -Y; YZ maps (x, y) to (0, x, y) and extrudes and cuts along +X.

Stand round parts upright along +Z, centred on x = 0, y = 0, with the bottom at z = 0. A turned part (a tapered body, a stepped shaft, a screw, a cap, a collar, a cup) is a half-profile on XZ with x as the radius (x >= 0) and y as the height, revolved 360 about the Z axis; a profile that starts at x > 0 leaves a bore. A hexagon is a 6-point polygon: across flats F means a corner radius of F / sqrt(3). A plain cylinder is a circle on XY, extruded.

Pockets: a pocket on the plane of the sketch that made the solid opens on the face on that plane (on XY, the bottom face at z = 0) and runs along that plane's normal. A pocket sketched on another plane is a cross hole: it cuts straight through the whole part in both directions and takes no length. For a 10 mm hole along X through a part standing on XY at height h, sketch a 10 mm circle on YZ at x = 0, y = h; along Y, sketch it on XZ at x = 0, y = h. Every pocket must cut material the part already has.

A helix adds a thread ring of max(1, 0.08 x diameter) mm outside the diameter, from z = 0.5 to the helix length, around the Z axis. Anything another part passes through must be wider than that part's outer size there; use the clearance the spec states.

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
            placement_text(&other.place),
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
    lines.push(format!("IT IS PLACED: {}.", placement_text(&part.place)));
    let carried: Vec<String> = plan
        .parts
        .iter()
        .filter_map(|other| match &other.place {
            Placement::On { parent, .. } if parent == &part.name => {
                Some(format!("{} ({})", other.name, placement_text(&other.place)))
            }
            _ => None,
        })
        .collect();
    if !carried.is_empty() {
        lines.push(format!("PARTS PLACED ON IT: {}.", carried.join("; ")));
    }
    lines.join("\n")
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
            " (op must be exactly sketch, extrude, revolve, pocket or helix; a rectangle, circle or polygon is the profile of a sketch step)",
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

fn feature_text(feature: &str) -> String {
    match feature {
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
                solid_plane = pending.map(|sketch| plane(sketch).to_owned());
                pending = None;
            }
            "revolve" => {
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
                    if plane(sketch) != solid {
                        found.push("cross_hole");
                    }
                }
                pending = None;
            }
            "helix" => found.push("thread"),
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

/// A hole through part of a solid: its box and the axis it runs along.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hole {
    /// The space the hole clears.
    pub space: Aabb,
    /// The axis the hole runs along.
    pub axis: usize,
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
    fn shifted(&self, by: [f64; 3]) -> Self {
        Self {
            solids: self.solids.iter().map(|solid| solid.shifted(by)).collect(),
            holes: self
                .holes
                .iter()
                .map(|hole| Hole {
                    space: hole.space.shifted(by),
                    axis: hole.axis,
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
                        if let Some(bore) = bore {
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
            "helix" => {
                let diameter = field(step, "diameter")?;
                let length = field(step, "length")?;
                let radius = diameter / 2.0 + (diameter * 0.08).max(1.0);
                solids.push(Aabb {
                    min: [-radius, -radius, 0.0],
                    max: [radius, radius, length.max(0.5)],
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
        let bore = (inner.is_finite() && inner > TOUCH_MM).then_some(Hole { space: bore, axis });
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
    let placed: Vec<PartGeometry> = geometry
        .iter()
        .zip(translations)
        .map(|(part, translation)| part.shifted(*translation))
        .collect();
    let fused = |a: &str, b: &str| {
        plan.fuse
            .iter()
            .any(|group| group.iter().any(|n| n == a) && group.iter().any(|n| n == b))
    };
    let mut notes = Vec::new();
    for i in 0..placed.len() {
        for j in (i + 1)..placed.len() {
            let (a_name, b_name) = (&plan.parts[i].name, &plan.parts[j].name);
            if fused(a_name, b_name) {
                continue;
            }
            if placed[i].bounds.intersection(placed[j].bounds).is_none() {
                continue;
            }
            if let Some(note) = pair_note(a_name, &placed[i], b_name, &placed[j]) {
                notes.push(note);
                if notes.len() >= MAX_OVERLAP_NOTES {
                    return notes;
                }
            }
        }
    }
    notes
}

fn pair_note(a_name: &str, a: &PartGeometry, b_name: &str, b: &PartGeometry) -> Option<String> {
    let mut tight: Option<String> = None;
    for solid_a in &a.solids {
        for solid_b in &b.solids {
            let Some(overlap) = solid_a.intersection(*solid_b) else {
                continue;
            };
            let through_a = fit(&a.holes, solid_b, &overlap);
            let through_b = fit(&b.holes, solid_a, &overlap);
            match (through_a, through_b) {
                (Some(Fit::Clear), _) | (_, Some(Fit::Clear)) => {}
                (Some(Fit::Tight(hole, size)), _) => {
                    tight.get_or_insert_with(|| tight_note(b_name, a_name, hole, size));
                }
                (_, Some(Fit::Tight(hole, size))) => {
                    tight.get_or_insert_with(|| tight_note(a_name, b_name, hole, size));
                }
                (None, None) => {
                    return Some(format!(
                        "'{a_name}' and '{b_name}' overlap at x {:.1}..{:.1}, y {:.1}..{:.1}, z {:.1}..{:.1} mm, and neither has a hole there for the other to pass through.",
                        overlap.min[0],
                        overlap.max[0],
                        overlap.min[1],
                        overlap.max[1],
                        overlap.min[2],
                        overlap.max[2]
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
fn fit(holes: &[Hole], solid: &Aabb, overlap: &Aabb) -> Option<Fit> {
    let mut best: Option<Fit> = None;
    for hole in holes {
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
            json!({"op": "place", "component": part.name, "x": round(*x), "y": round(*y), "z": round(*z)})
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
    let sentence = summary
        .split(['.', ':', ';'])
        .next()
        .unwrap_or(summary)
        .trim();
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
    fn plan_rules_name_the_problem() {
        let base = |parts: Value| parse_plan(&json!({"summary": "x", "parts": parts})).unwrap_err();
        assert!(base(json!([{"name": "a", "spec": "s"}])).contains("3 to 16 parts"));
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
}
