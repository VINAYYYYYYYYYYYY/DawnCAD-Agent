//! Deterministic mechanical engineering calculations and handbook lookups.
//!
//! This module owns the pure calculation path behind `POST /api/studio/calc`
//! and the calculator hook in chat. Every result is derived from a fixed
//! table or a closed-form formula, so the same input always produces the
//! same numbers. Nominal material values are handbook figures, not a
//! substitute for a supplier certificate.

use serde::{Deserialize, Serialize};

/// The assumption attached to every nominal material lookup.
pub const MATERIAL_ASSUMPTION: &str =
    "Nominal handbook values — verify supplier mill cert before fabrication.";

/// The concise addendum appended to the remote chat prompt.
pub const CALC_INSTRUCTION: &str = r#"Deterministic engineering calculations: when the user asks for a standard calculation or material lookup, you may answer with a short prose explanation and exactly one fenced ```json block containing {"calc": { ... }}. Supported calc requests:
{"calc":{"kind":"iso_fit","nominal_mm":20,"hole_class":"H7","shaft_class":"g6"}}
{"calc":{"kind":"bolt_clearance","metric_size":"M6","fit":"medium"}}
{"calc":{"kind":"beam_bending","support":"cantilever","load_n":200,"length_mm":60,"width_mm":40,"thickness_mm":6,"material":"6061-T6"}}
{"calc":{"kind":"shaft_torsion","torque_nm":45,"diameter_mm":12,"length_mm":200,"material":"4140"}}
{"calc":{"kind":"material_lookup","material":"6061-T6"}}
{"calc":{"kind":"cots_lookup","part":"NEMA 17"}}
A calc block is never combined with script, template or assembly_plan in the same reply. The application evaluates the calc and shows the verified result; use its returned numbers rather than inventing any."#;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CalcRequest {
    IsoFit {
        nominal_mm: f64,
        hole_class: String,
        shaft_class: String,
    },
    BoltClearance {
        metric_size: String,
        #[serde(default = "default_bolt_fit")]
        fit: String,
    },
    BeamBending {
        support: String,
        load_n: f64,
        length_mm: f64,
        width_mm: f64,
        thickness_mm: f64,
        #[serde(default = "default_material")]
        material: String,
    },
    ShaftTorsion {
        torque_nm: f64,
        diameter_mm: f64,
        #[serde(default)]
        length_mm: Option<f64>,
        #[serde(default = "default_material")]
        material: String,
    },
    MaterialLookup {
        material: String,
    },
    CotsLookup {
        part: String,
    },
}

fn default_bolt_fit() -> String {
    "medium".to_owned()
}

fn default_material() -> String {
    "6061-T6".to_owned()
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CalcField {
    pub label: String,
    pub value: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CalcOutput {
    pub label: String,
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CalcResult {
    pub kind: String,
    pub title: String,
    pub standard: String,
    pub status: String,
    pub summary: String,
    pub inputs: Vec<CalcField>,
    pub outputs: Vec<CalcOutput>,
    #[serde(default)]
    pub assumptions: Vec<String>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

struct Material {
    name: &'static str,
    density_g_cm3: f64,
    e_gpa: f64,
    g_gpa: f64,
    nu: f64,
    yield_mpa: f64,
    uts_mpa: f64,
    aliases: &'static [&'static str],
}

const MATERIALS: &[Material] = &[
    Material {
        name: "6061-T6",
        density_g_cm3: 2.70,
        e_gpa: 68.9,
        g_gpa: 26.0,
        nu: 0.33,
        yield_mpa: 276.0,
        uts_mpa: 310.0,
        aliases: &[
            "6061-T6",
            "6061",
            "aluminium 6061-t6",
            "aluminum 6061-t6",
            "al 6061-t6",
            "aluminium 6061",
            "aluminum 6061",
        ],
    },
    Material {
        name: "7075-T6",
        density_g_cm3: 2.81,
        e_gpa: 71.7,
        g_gpa: 26.9,
        nu: 0.33,
        yield_mpa: 503.0,
        uts_mpa: 572.0,
        aliases: &[
            "7075-T6",
            "7075",
            "aluminium 7075-t6",
            "aluminum 7075-t6",
            "al 7075-t6",
            "aluminium 7075",
            "aluminum 7075",
        ],
    },
    Material {
        name: "1018",
        density_g_cm3: 7.87,
        e_gpa: 205.0,
        g_gpa: 80.0,
        nu: 0.29,
        yield_mpa: 370.0,
        uts_mpa: 440.0,
        aliases: &["1018", "1018 steel", "mild steel", "mild-steel", "low carbon steel"],
    },
    Material {
        name: "4140",
        density_g_cm3: 7.85,
        e_gpa: 205.0,
        g_gpa: 80.0,
        nu: 0.29,
        yield_mpa: 655.0,
        uts_mpa: 850.0,
        aliases: &["4140", "4140 steel", "4140-steel", "chrome moly steel"],
    },
    Material {
        name: "304",
        density_g_cm3: 8.00,
        e_gpa: 193.0,
        g_gpa: 77.0,
        nu: 0.29,
        yield_mpa: 215.0,
        uts_mpa: 505.0,
        aliases: &[
            "304",
            "304 stainless",
            "304 stainless steel",
            "304 ss",
            "ss304",
            "aisi 304",
        ],
    },
    Material {
        name: "316L",
        density_g_cm3: 8.00,
        e_gpa: 193.0,
        g_gpa: 77.0,
        nu: 0.29,
        yield_mpa: 205.0,
        uts_mpa: 515.0,
        aliases: &[
            "316L",
            "316",
            "316 stainless",
            "316 stainless steel",
            "316l stainless",
            "316l stainless steel",
            "ss316l",
            "aisi 316l",
        ],
    },
    Material {
        name: "C93200",
        density_g_cm3: 8.83,
        e_gpa: 100.0,
        g_gpa: 38.0,
        nu: 0.34,
        yield_mpa: 125.0,
        uts_mpa: 240.0,
        aliases: &[
            "C93200",
            "C932",
            "bronze",
            "bearing bronze",
            "932 bronze",
            "c93200 bronze",
        ],
    },
    Material {
        name: "Ti-6Al-4V",
        density_g_cm3: 4.43,
        e_gpa: 113.8,
        g_gpa: 44.0,
        nu: 0.342,
        yield_mpa: 880.0,
        uts_mpa: 950.0,
        aliases: &[
            "Ti-6Al-4V",
            "Ti6Al4V",
            "titanium",
            "ti 6al 4v",
            "ti-6al-4v",
            "grade 5 titanium",
            "ti64",
        ],
    },
    Material {
        name: "PLA",
        density_g_cm3: 1.24,
        e_gpa: 3.5,
        g_gpa: 1.3,
        nu: 0.36,
        yield_mpa: 50.0,
        uts_mpa: 60.0,
        aliases: &["PLA", "pla plastic"],
    },
    Material {
        name: "PETG",
        density_g_cm3: 1.27,
        e_gpa: 2.1,
        g_gpa: 0.8,
        nu: 0.38,
        yield_mpa: 45.0,
        uts_mpa: 50.0,
        aliases: &["PETG", "petg plastic"],
    },
    Material {
        name: "ABS",
        density_g_cm3: 1.04,
        e_gpa: 2.2,
        g_gpa: 0.8,
        nu: 0.35,
        yield_mpa: 40.0,
        uts_mpa: 44.0,
        aliases: &["ABS", "abs plastic"],
    },
    Material {
        name: "PA12",
        density_g_cm3: 1.01,
        e_gpa: 1.8,
        g_gpa: 0.65,
        nu: 0.40,
        yield_mpa: 45.0,
        uts_mpa: 50.0,
        aliases: &["PA12", "PA 12", "nylon", "nylon 12", "nylon-12"],
    },
    Material {
        name: "POM",
        density_g_cm3: 1.41,
        e_gpa: 3.1,
        g_gpa: 1.1,
        nu: 0.35,
        yield_mpa: 65.0,
        uts_mpa: 70.0,
        aliases: &["POM", "delrin", "acetal", "polyoxymethylene"],
    },
];

fn material_key(text: &str) -> String {
    text.chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .map(|character| character.to_ascii_lowercase())
        .collect()
}

fn lookup_material(name: &str) -> Result<&'static Material, String> {
    let key = material_key(name);
    if key.is_empty() {
        return Err("material name is required".to_owned());
    }
    MATERIALS
        .iter()
        .find(|material| {
            let canonical = material_key(material.name);
            canonical == key
                || material
                    .aliases
                    .iter()
                    .any(|alias| material_key(alias) == key)
        })
        .ok_or_else(|| {
            format!(
                "unknown material '{name}'; supported: {}",
                MATERIALS
                    .iter()
                    .map(|material| material.name)
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        })
}

fn contains_word_phrase(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let mut offset = 0usize;
    while let Some(found) = haystack[offset..].find(needle) {
        let start = offset + found;
        let end = start + needle.len();
        let before_ok = haystack[..start]
            .chars()
            .next_back()
            .is_none_or(|character| !character.is_alphanumeric());
        let after_ok = haystack[end..]
            .chars()
            .next()
            .is_none_or(|character| !character.is_alphanumeric());
        if before_ok && after_ok {
            return true;
        }
        offset = end;
        if offset >= haystack.len() {
            break;
        }
    }
    false
}

fn find_material_in_text(text: &str) -> Option<&'static str> {
    let lower = text.to_lowercase();
    let mut best: Option<(usize, &'static str)> = None;
    for material in MATERIALS {
        for alias in material.aliases {
            let alias_lower = alias.to_lowercase();
            if contains_word_phrase(&lower, &alias_lower) {
                let length = alias_lower.len();
                if best.is_none_or(|(best_length, _)| length > best_length) {
                    best = Some((length, material.name));
                }
            }
        }
    }
    best.map(|(_, name)| name)
}

fn finite_positive(label: &str, value: f64) -> Result<f64, String> {
    if value.is_finite() && value > 0.0 {
        Ok(value)
    } else {
        Err(format!("{label} must be a finite positive number"))
    }
}

fn field(label: &str, value: impl Into<String>) -> CalcField {
    CalcField {
        label: label.to_owned(),
        value: value.into(),
    }
}

fn output(label: &str, value: impl Into<String>, unit: Option<&str>) -> CalcOutput {
    CalcOutput {
        label: label.to_owned(),
        value: value.into(),
        unit: unit.map(str::to_owned),
    }
}

/// Evaluate one deterministic engineering calculation.
///
/// # Errors
///
/// Returns a human-readable message when an input is out of range, a class
/// or size is unsupported, or a material is unknown.
pub fn evaluate(request: &CalcRequest) -> Result<CalcResult, String> {
    match request {
        CalcRequest::IsoFit {
            nominal_mm,
            hole_class,
            shaft_class,
        } => evaluate_iso_fit(*nominal_mm, hole_class, shaft_class),
        CalcRequest::BoltClearance { metric_size, fit } => {
            evaluate_bolt_clearance(metric_size, fit)
        }
        CalcRequest::BeamBending {
            support,
            load_n,
            length_mm,
            width_mm,
            thickness_mm,
            material,
        } => evaluate_beam_bending(
            support,
            *load_n,
            *length_mm,
            *width_mm,
            *thickness_mm,
            material,
        ),
        CalcRequest::ShaftTorsion {
            torque_nm,
            diameter_mm,
            length_mm,
            material,
        } => evaluate_shaft_torsion(*torque_nm, *diameter_mm, *length_mm, material),
        CalcRequest::MaterialLookup { material } => evaluate_material_lookup(material),
        CalcRequest::CotsLookup { part } => evaluate_cots_lookup(part),
    }
}

// ---------------------------------------------------------------------------
// ISO 286 fits
// ---------------------------------------------------------------------------

struct IsoRange {
    max_mm: f64,
    it6: f64,
    it7: f64,
    it8: f64,
    it9: f64,
}

/// ISO 286 standard tolerance grades by nominal diameter range (µm).
const ISO_RANGES: &[IsoRange] = &[
    IsoRange { max_mm: 3.0, it6: 6.0, it7: 10.0, it8: 14.0, it9: 25.0 },
    IsoRange { max_mm: 6.0, it6: 8.0, it7: 12.0, it8: 18.0, it9: 30.0 },
    IsoRange { max_mm: 10.0, it6: 9.0, it7: 15.0, it8: 22.0, it9: 36.0 },
    IsoRange { max_mm: 18.0, it6: 11.0, it7: 18.0, it8: 27.0, it9: 43.0 },
    IsoRange { max_mm: 30.0, it6: 13.0, it7: 21.0, it8: 33.0, it9: 52.0 },
    IsoRange { max_mm: 50.0, it6: 16.0, it7: 25.0, it8: 39.0, it9: 62.0 },
    IsoRange { max_mm: 80.0, it6: 19.0, it7: 30.0, it8: 46.0, it9: 74.0 },
    IsoRange { max_mm: 120.0, it6: 22.0, it7: 35.0, it8: 54.0, it9: 87.0 },
    IsoRange { max_mm: 180.0, it6: 25.0, it7: 40.0, it8: 63.0, it9: 100.0 },
    IsoRange { max_mm: 250.0, it6: 29.0, it7: 46.0, it8: 72.0, it9: 115.0 },
    IsoRange { max_mm: 315.0, it6: 32.0, it7: 52.0, it8: 81.0, it9: 130.0 },
    IsoRange { max_mm: 400.0, it6: 36.0, it7: 57.0, it8: 89.0, it9: 140.0 },
    IsoRange { max_mm: 500.0, it6: 40.0, it7: 63.0, it8: 97.0, it9: 155.0 },
];

const G_SHAFT: [f64; 13] = [
    -2.0, -4.0, -5.0, -6.0, -7.0, -9.0, -10.0, -12.0, -14.0, -15.0, -17.0, -18.0, -20.0,
];
const F_SHAFT: [f64; 13] = [
    -6.0, -10.0, -13.0, -16.0, -20.0, -25.0, -30.0, -36.0, -43.0, -50.0, -56.0, -62.0, -68.0,
];
const K_SHAFT: [f64; 13] = [
    0.0, 1.0, 1.0, 1.0, 2.0, 2.0, 2.0, 3.0, 3.0, 4.0, 4.0, 4.0, 5.0,
];
const M_SHAFT: [f64; 13] = [
    2.0, 4.0, 6.0, 7.0, 8.0, 9.0, 11.0, 13.0, 15.0, 17.0, 20.0, 21.0, 23.0,
];
const N_SHAFT: [f64; 13] = [
    4.0, 8.0, 10.0, 12.0, 15.0, 17.0, 20.0, 23.0, 27.0, 31.0, 34.0, 37.0, 40.0,
];
const P_SHAFT: [f64; 13] = [
    6.0, 12.0, 15.0, 18.0, 22.0, 26.0, 32.0, 37.0, 43.0, 50.0, 56.0, 62.0, 68.0,
];

fn iso_range_index(nominal_mm: f64) -> Result<usize, String> {
    if !nominal_mm.is_finite() || !(1.0..=500.0).contains(&nominal_mm) {
        return Err("nominal diameter must be a finite value from 1 mm to 500 mm".to_owned());
    }
    ISO_RANGES
        .iter()
        .position(|range| nominal_mm <= range.max_mm)
        .ok_or_else(|| "nominal diameter is outside the ISO 286 table".to_owned())
}

fn r_shaft_deviation(nominal_mm: f64) -> f64 {
    if nominal_mm <= 3.0 {
        10.0
    } else if nominal_mm <= 6.0 {
        15.0
    } else if nominal_mm <= 10.0 {
        19.0
    } else if nominal_mm <= 18.0 {
        23.0
    } else if nominal_mm <= 30.0 {
        28.0
    } else if nominal_mm <= 50.0 {
        34.0
    } else if nominal_mm <= 65.0 {
        41.0
    } else if nominal_mm <= 80.0 {
        43.0
    } else if nominal_mm <= 100.0 {
        51.0
    } else if nominal_mm <= 120.0 {
        54.0
    } else if nominal_mm <= 140.0 {
        63.0
    } else if nominal_mm <= 160.0 {
        65.0
    } else if nominal_mm <= 180.0 {
        68.0
    } else if nominal_mm <= 200.0 {
        77.0
    } else if nominal_mm <= 225.0 {
        80.0
    } else if nominal_mm <= 250.0 {
        84.0
    } else if nominal_mm <= 280.0 {
        94.0
    } else if nominal_mm <= 315.0 {
        98.0
    } else if nominal_mm <= 355.0 {
        108.0
    } else if nominal_mm <= 400.0 {
        114.0
    } else if nominal_mm <= 450.0 {
        126.0
    } else {
        132.0
    }
}

fn iso_it(range: &IsoRange, grade: u32) -> Option<f64> {
    match grade {
        6 => Some(range.it6),
        7 => Some(range.it7),
        8 => Some(range.it8),
        9 => Some(range.it9),
        _ => None,
    }
}

fn parse_class(class_text: &str) -> (String, u32) {
    let trimmed = class_text.trim();
    let letters: String = trimmed
        .chars()
        .take_while(|character| character.is_ascii_alphabetic())
        .collect();
    let digits: String = trimmed
        .chars()
        .skip_while(|character| character.is_ascii_alphabetic())
        .collect();
    (letters.to_ascii_uppercase(), digits.parse::<u32>().unwrap_or(0))
}

fn iso_fit_deviations(
    nominal_mm: f64,
    range_index: usize,
    hole_class: &str,
    shaft_class: &str,
) -> Result<(f64, f64, f64, f64, String, String), String> {
    let range = &ISO_RANGES[range_index];
    let (hole_letters, hole_grade) = parse_class(hole_class);
    let (shaft_letters, shaft_grade) = parse_class(shaft_class);

    let (hole_ei, hole_es, hole_label) = match (hole_letters.as_str(), hole_grade) {
        ("H", 7..=9) => {
            let it = iso_it(range, hole_grade).ok_or_else(|| {
                format!("unsupported ISO 286 hole class '{hole_class}'")
            })?;
            (0.0, it, format!("H{hole_grade}"))
        }
        ("G", 7) => {
            let it = iso_it(range, 7).unwrap_or(0.0);
            let ei = -G_SHAFT[range_index];
            (ei, ei + it, "G7".to_owned())
        }
        ("JS", 7) => {
            let it = iso_it(range, 7).unwrap_or(0.0);
            (-it / 2.0, it / 2.0, "JS7".to_owned())
        }
        _ => {
            return Err(format!(
                "unsupported ISO 286 hole class '{hole_class}'; supported: H7, H8, H9, G7, JS7"
            ));
        }
    };

    let (shaft_ei, shaft_es, shaft_label) = match (shaft_letters.as_str(), shaft_grade) {
        ("G", 6) | ("F", 7) | ("H", 6 | 7) | ("JS", 6) | ("K", 6) | ("M", 6) | ("N", 6)
        | ("P", 6) | ("R", 6) => {
            let it = iso_it(range, shaft_grade)
                .ok_or_else(|| format!("unsupported ISO 286 shaft class '{shaft_class}'"))?;
            let label = match shaft_letters.as_str() {
                "JS" => "js".to_owned(),
                other => other.to_ascii_lowercase(),
            } + &shaft_grade.to_string();
            match (shaft_letters.as_str(), shaft_grade) {
                ("H", _) => (-it, 0.0, label),
                ("G", _) => (G_SHAFT[range_index] - it, G_SHAFT[range_index], label),
                ("F", _) => (F_SHAFT[range_index] - it, F_SHAFT[range_index], label),
                ("JS", _) => (-it / 2.0, it / 2.0, label),
                ("K", _) => (K_SHAFT[range_index], K_SHAFT[range_index] + it, label),
                ("M", _) => (M_SHAFT[range_index], M_SHAFT[range_index] + it, label),
                ("N", _) => (N_SHAFT[range_index], N_SHAFT[range_index] + it, label),
                ("P", _) => (P_SHAFT[range_index], P_SHAFT[range_index] + it, label),
                ("R", _) => {
                    let deviation = r_shaft_deviation(nominal_mm);
                    (deviation, deviation + it, label)
                }
                _ => unreachable!(),
            }
        }
        _ => {
            return Err(format!(
                "unsupported ISO 286 shaft class '{shaft_class}'; supported: g6, f7, h6, h7, js6, k6, m6, n6, p6, r6"
            ));
        }
    };

    Ok((hole_ei, hole_es, shaft_ei, shaft_es, hole_label, shaft_label))
}

fn evaluate_iso_fit(
    nominal_mm: f64,
    hole_class: &str,
    shaft_class: &str,
) -> Result<CalcResult, String> {
    let range_index = iso_range_index(nominal_mm)?;
    let (hole_ei, hole_es, shaft_ei, shaft_es, hole_label, shaft_label) =
        iso_fit_deviations(nominal_mm, range_index, hole_class, shaft_class)?;

    let hole_min = nominal_mm + hole_ei / 1000.0;
    let hole_max = nominal_mm + hole_es / 1000.0;
    let shaft_min = nominal_mm + shaft_ei / 1000.0;
    let shaft_max = nominal_mm + shaft_es / 1000.0;

    let min_clearance_um = hole_ei - shaft_es;
    let max_clearance_um = hole_es - shaft_ei;
    let min_clearance_mm = min_clearance_um / 1000.0;
    let max_clearance_mm = max_clearance_um / 1000.0;

    let fit_type = if min_clearance_um >= 0.0 {
        "Clearance fit"
    } else if max_clearance_um < 0.0 {
        "Interference fit"
    } else {
        "Transition fit"
    };
    let max_interference_um = (-min_clearance_um).max(0.0);
    let heavy_interference = fit_type == "Interference fit" && max_interference_um >= 50.0;
    let status = if heavy_interference { "caution" } else { "info" };

    let mut warnings = Vec::new();
    if fit_type == "Interference fit" {
        warnings.push(
            "Interference fit: verify the press/heating assembly method and joint stresses."
                .to_owned(),
        );
    }
    if heavy_interference {
        warnings.push(format!(
            "Heavy interference ({max_interference_um:.0} µm max): check hoop stress and assembly load."
        ));
    }

    let clearance_text = if min_clearance_um >= 0.0 {
        format!(
            "clearance {:.0}–{:.0} µm ({:.3}–{:.3} mm)",
            min_clearance_um, max_clearance_um, min_clearance_mm, max_clearance_mm
        )
    } else if max_clearance_um < 0.0 {
        format!(
            "interference {:.0}–{:.0} µm ({:.3}–{:.3} mm)",
            -max_clearance_um, -min_clearance_um, -max_clearance_mm, -min_clearance_mm
        )
    } else {
        format!(
            "clearance {:.0} µm to interference {:.0} µm ({:.3} to {:.3} mm)",
            max_clearance_um, -min_clearance_um, max_clearance_mm, -min_clearance_mm
        )
    };

    let summary = format!(
        "{nominal_mm} mm {hole_label}/{shaft_label}: {fit_type}; hole {hole_min:.3}–{hole_max:.3} mm, shaft {shaft_min:.3}–{shaft_max:.3} mm; {clearance_text}."
    );

    Ok(CalcResult {
        kind: "iso_fit".to_owned(),
        title: format!("ISO 286 fit — {nominal_mm} mm {hole_label}/{shaft_label}"),
        standard: "ISO 286-1/286-2 limits and fits".to_owned(),
        status: status.to_owned(),
        summary,
        inputs: vec![
            field("Nominal diameter", format!("{nominal_mm}")),
            field("Hole class", hole_label),
            field("Shaft class", shaft_label),
        ],
        outputs: vec![
            output("Hole min", format!("{hole_min:.3}"), Some("mm")),
            output("Hole max", format!("{hole_max:.3}"), Some("mm")),
            output("Shaft min", format!("{shaft_min:.3}"), Some("mm")),
            output("Shaft max", format!("{shaft_max:.3}"), Some("mm")),
            output(
                "Min clearance / Max interference",
                format!("{min_clearance_um:.1}"),
                Some("µm"),
            ),
            output(
                "Min clearance / Max interference",
                format!("{min_clearance_mm:.3}"),
                Some("mm"),
            ),
            output(
                "Max clearance / Min interference",
                format!("{max_clearance_um:.1}"),
                Some("µm"),
            ),
            output(
                "Max clearance / Min interference",
                format!("{max_clearance_mm:.3}"),
                Some("mm"),
            ),
            output("Fit type", fit_type, None),
        ],
        assumptions: vec![
            MATERIAL_ASSUMPTION.to_owned(),
            "ISO 286 standard tolerance grades and fundamental deviations at 20 °C; no form or position error is included."
                .to_owned(),
        ],
        warnings,
    })
}

// ---------------------------------------------------------------------------
// ISO 273 / ISO 4762 bolt clearance
// ---------------------------------------------------------------------------

struct BoltData {
    size: &'static str,
    pitch_mm: f64,
    tap_drill_mm: f64,
    fine_mm: f64,
    medium_mm: f64,
    coarse_mm: f64,
    head_diameter_mm: f64,
    head_height_mm: f64,
}

const BOLTS: &[BoltData] = &[
    BoltData {
        size: "M2",
        pitch_mm: 0.40,
        tap_drill_mm: 1.60,
        fine_mm: 2.2,
        medium_mm: 2.4,
        coarse_mm: 2.6,
        head_diameter_mm: 3.8,
        head_height_mm: 2.0,
    },
    BoltData {
        size: "M2.5",
        pitch_mm: 0.45,
        tap_drill_mm: 2.05,
        fine_mm: 2.7,
        medium_mm: 2.9,
        coarse_mm: 3.1,
        head_diameter_mm: 4.5,
        head_height_mm: 2.5,
    },
    BoltData {
        size: "M3",
        pitch_mm: 0.50,
        tap_drill_mm: 2.50,
        fine_mm: 3.2,
        medium_mm: 3.4,
        coarse_mm: 3.6,
        head_diameter_mm: 5.5,
        head_height_mm: 3.0,
    },
    BoltData {
        size: "M4",
        pitch_mm: 0.70,
        tap_drill_mm: 3.30,
        fine_mm: 4.3,
        medium_mm: 4.5,
        coarse_mm: 4.8,
        head_diameter_mm: 7.0,
        head_height_mm: 4.0,
    },
    BoltData {
        size: "M5",
        pitch_mm: 0.80,
        tap_drill_mm: 4.20,
        fine_mm: 5.3,
        medium_mm: 5.5,
        coarse_mm: 5.8,
        head_diameter_mm: 8.5,
        head_height_mm: 5.0,
    },
    BoltData {
        size: "M6",
        pitch_mm: 1.00,
        tap_drill_mm: 5.00,
        fine_mm: 6.4,
        medium_mm: 6.6,
        coarse_mm: 7.0,
        head_diameter_mm: 10.0,
        head_height_mm: 6.0,
    },
    BoltData {
        size: "M8",
        pitch_mm: 1.25,
        tap_drill_mm: 6.80,
        fine_mm: 8.4,
        medium_mm: 9.0,
        coarse_mm: 10.0,
        head_diameter_mm: 13.0,
        head_height_mm: 8.0,
    },
    BoltData {
        size: "M10",
        pitch_mm: 1.50,
        tap_drill_mm: 8.50,
        fine_mm: 10.5,
        medium_mm: 11.0,
        coarse_mm: 12.0,
        head_diameter_mm: 16.0,
        head_height_mm: 10.0,
    },
    BoltData {
        size: "M12",
        pitch_mm: 1.75,
        tap_drill_mm: 10.20,
        fine_mm: 13.0,
        medium_mm: 13.5,
        coarse_mm: 14.5,
        head_diameter_mm: 18.0,
        head_height_mm: 12.0,
    },
    BoltData {
        size: "M16",
        pitch_mm: 2.00,
        tap_drill_mm: 14.00,
        fine_mm: 17.0,
        medium_mm: 17.5,
        coarse_mm: 18.5,
        head_diameter_mm: 24.0,
        head_height_mm: 16.0,
    },
    BoltData {
        size: "M20",
        pitch_mm: 2.50,
        tap_drill_mm: 17.50,
        fine_mm: 21.0,
        medium_mm: 22.0,
        coarse_mm: 24.0,
        head_diameter_mm: 30.0,
        head_height_mm: 20.0,
    },
    BoltData {
        size: "M24",
        pitch_mm: 3.00,
        tap_drill_mm: 21.00,
        fine_mm: 25.0,
        medium_mm: 26.0,
        coarse_mm: 28.0,
        head_diameter_mm: 36.0,
        head_height_mm: 24.0,
    },
];

fn lookup_bolt(size: &str) -> Result<&'static BoltData, String> {
    let normalized = size.trim().to_ascii_uppercase();
    BOLTS
        .iter()
        .find(|bolt| bolt.size.eq_ignore_ascii_case(&normalized))
        .ok_or_else(|| {
            format!(
                "unsupported metric bolt size '{size}'; supported: {}",
                BOLTS
                    .iter()
                    .map(|bolt| bolt.size)
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        })
}

fn evaluate_bolt_clearance(metric_size: &str, fit: &str) -> Result<CalcResult, String> {
    let bolt = lookup_bolt(metric_size)?;
    let fit_key = fit.trim().to_ascii_lowercase();
    let selected_clearance = match fit_key.as_str() {
        "fine" => bolt.fine_mm,
        "medium" => bolt.medium_mm,
        "coarse" => bolt.coarse_mm,
        _ => {
            return Err(format!(
                "unsupported bolt fit '{fit}'; supported: fine, medium, coarse"
            ));
        }
    };
    let counterbore_diameter = bolt.head_diameter_mm + 1.0;
    let counterbore_depth = bolt.head_height_mm + 0.5;
    let summary = format!(
        "{} {fit_key} clearance hole {selected_clearance:.1} mm; coarse pitch {:.2} mm, tap drill {:.2} mm; ISO 4762 head {:.1} × {:.1} mm; counterbore {:.1} mm dia × {:.1} mm deep.",
        bolt.size,
        bolt.pitch_mm,
        bolt.tap_drill_mm,
        bolt.head_diameter_mm,
        bolt.head_height_mm,
        counterbore_diameter,
        counterbore_depth
    );

    Ok(CalcResult {
        kind: "bolt_clearance".to_owned(),
        title: format!("Bolt clearance — {} {fit_key}", bolt.size),
        standard: "ISO 273 clearance holes / ISO 4762 socket head cap screws".to_owned(),
        status: "info".to_owned(),
        summary,
        inputs: vec![
            field("Metric size", bolt.size),
            field("Fit", fit_key),
        ],
        outputs: vec![
            output(
                "Clearance hole (fine)",
                format!("{:.1}", bolt.fine_mm),
                Some("mm"),
            ),
            output(
                "Clearance hole (medium)",
                format!("{:.1}", bolt.medium_mm),
                Some("mm"),
            ),
            output(
                "Clearance hole (coarse)",
                format!("{:.1}", bolt.coarse_mm),
                Some("mm"),
            ),
            output(
                "Selected clearance hole",
                format!("{selected_clearance:.1}"),
                Some("mm"),
            ),
            output(
                "Coarse thread pitch",
                format!("{:.2}", bolt.pitch_mm),
                Some("mm"),
            ),
            output(
                "Standard tap drill",
                format!("{:.2}", bolt.tap_drill_mm),
                Some("mm"),
            ),
            output(
                "ISO 4762 head diameter",
                format!("{:.1}", bolt.head_diameter_mm),
                Some("mm"),
            ),
            output(
                "ISO 4762 head height",
                format!("{:.1}", bolt.head_height_mm),
                Some("mm"),
            ),
            output(
                "Recommended counterbore diameter",
                format!("{counterbore_diameter:.1}"),
                Some("mm"),
            ),
            output(
                "Recommended counterbore depth",
                format!("{counterbore_depth:.1}"),
                Some("mm"),
            ),
        ],
        assumptions: vec![
            MATERIAL_ASSUMPTION.to_owned(),
            "ISO 273 fine/medium/coarse clearance series for the stated metric size; ISO 4762 nominal head dimensions."
                .to_owned(),
            "Recommended counterbore diameter = ISO 4762 head diameter + 1.0 mm and depth = head height + 0.5 mm."
                .to_owned(),
        ],
        warnings: Vec::new(),
    })
}

// ---------------------------------------------------------------------------
// Beam bending
// ---------------------------------------------------------------------------

fn evaluate_beam_bending(
    support: &str,
    load_n: f64,
    length_mm: f64,
    width_mm: f64,
    thickness_mm: f64,
    material_name: &str,
) -> Result<CalcResult, String> {
    let load_n = finite_positive("load_n", load_n)?;
    let length_mm = finite_positive("length_mm", length_mm)?;
    let width_mm = finite_positive("width_mm", width_mm)?;
    let thickness_mm = finite_positive("thickness_mm", thickness_mm)?;
    let material = lookup_material(material_name)?;
    let support_key = support
        .trim()
        .to_ascii_lowercase()
        .replace([' ', '-'], "_");
    let (support_label, moment_factor) = match support_key.as_str() {
        "cantilever" => ("Cantilever", 1.0),
        "simply_supported" | "simplysupported" | "simple_support" => {
            ("Simply supported", 0.25)
        }
        _ => {
            return Err(format!(
                "unsupported beam support '{support}'; supported: cantilever, simply_supported"
            ));
        }
    };

    let e_mpa = material.e_gpa * 1000.0;
    let second_moment = width_mm * thickness_mm.powi(3) / 12.0;
    let moment_nmm = load_n * length_mm * moment_factor;
    let deflection_factor = if moment_factor == 1.0 { 3.0 } else { 48.0 };
    let deflection_mm = load_n * length_mm.powi(3) / (deflection_factor * e_mpa * second_moment);
    let stress_mpa =
        6.0 * moment_nmm / (width_mm * thickness_mm * thickness_mm);
    if !stress_mpa.is_finite() || stress_mpa <= 0.0 {
        return Err(
            "calculated stress underflowed to zero; check load and dimensions".to_owned(),
        );
    }
    let safety_factor = material.yield_mpa / stress_mpa;
    let status = if safety_factor >= 2.0 {
        "pass"
    } else if safety_factor >= 1.2 {
        "caution"
    } else {
        "fail"
    };

    let mut warnings = Vec::new();
    if deflection_mm > length_mm / 100.0 {
        warnings.push(format!(
            "Deflection {deflection_mm:.3} mm exceeds L/100; check serviceability limits."
        ));
    }
    if safety_factor < 1.2 {
        warnings.push(format!(
            "Safety factor {safety_factor:.2} is below 1.2; redesign or select a stronger material."
        ));
    }

    let summary = format!(
        "{support_label} beam: max moment {:.3} N·m, bending stress {stress_mpa:.3} MPa, deflection {deflection_mm:.3} mm, safety factor {safety_factor:.2} ({status}) using {} yield {:.0} MPa.",
        moment_nmm / 1000.0,
        material.name,
        material.yield_mpa
    );

    Ok(CalcResult {
        kind: "beam_bending".to_owned(),
        title: format!("Beam bending — {support_label}, {} × {} mm", width_mm, thickness_mm),
        standard: "Euler-Bernoulli beam theory (uniform rectangular section)".to_owned(),
        status: status.to_owned(),
        summary,
        inputs: vec![
            field("Support", support_label),
            field("Load", format!("{load_n}")),
            field("Length", format!("{length_mm}")),
            field("Width", format!("{width_mm}")),
            field("Thickness", format!("{thickness_mm}")),
            field("Material", material.name),
        ],
        outputs: vec![
            output(
                "Second moment of area (I)",
                format!("{second_moment:.1}"),
                Some("mm^4"),
            ),
            output(
                "Max bending moment",
                format!("{moment_nmm:.3}"),
                Some("N·mm"),
            ),
            output(
                "Max bending moment",
                format!("{:.3}", moment_nmm / 1000.0),
                Some("N·m"),
            ),
            output("Bending stress", format!("{stress_mpa:.3}"), Some("MPa")),
            output("Deflection", format!("{deflection_mm:.3}"), Some("mm")),
            output("Safety factor", format!("{safety_factor:.2}"), None),
            output(
                "Yield strength",
                format!("{:.0}", material.yield_mpa),
                Some("MPa"),
            ),
        ],
        assumptions: vec![
            MATERIAL_ASSUMPTION.to_owned(),
            format!(
                "Euler-Bernoulli small-deflection theory; rectangular section b = {width_mm} mm, h = {thickness_mm} mm; static point load {} at {}.",
                if moment_factor == 1.0 {
                    "at the free end"
                } else {
                    "at midspan"
                },
                if moment_factor == 1.0 {
                    "L"
                } else {
                    "L/2"
                }
            ),
        ],
        warnings,
    })
}

// ---------------------------------------------------------------------------
// Shaft torsion
// ---------------------------------------------------------------------------

fn evaluate_shaft_torsion(
    torque_nm: f64,
    diameter_mm: f64,
    length_mm: Option<f64>,
    material_name: &str,
) -> Result<CalcResult, String> {
    let torque_nm = finite_positive("torque_nm", torque_nm)?;
    let diameter_mm = finite_positive("diameter_mm", diameter_mm)?;
    let length_mm = match length_mm {
        Some(length) => Some(finite_positive("length_mm", length)?),
        None => None,
    };
    let material = lookup_material(material_name)?;

    let torque_nmm = torque_nm * 1000.0;
    let polar_moment = std::f64::consts::PI * diameter_mm.powi(4) / 32.0;
    let shear_mpa = 16.0 * torque_nmm / (std::f64::consts::PI * diameter_mm.powi(3));
    let von_mises_mpa = shear_mpa * 3.0_f64.sqrt();
    if !shear_mpa.is_finite() || shear_mpa <= 0.0 || !von_mises_mpa.is_finite() || von_mises_mpa <= 0.0 {
        return Err(
            "calculated stress underflowed to zero; check load and dimensions".to_owned(),
        );
    }
    let safety_factor = material.yield_mpa / von_mises_mpa;
    let status = if safety_factor >= 2.0 {
        "pass"
    } else if safety_factor >= 1.2 {
        "caution"
    } else {
        "fail"
    };

    let twist_degrees = length_mm.map(|length| {
        let g_mpa = material.g_gpa * 1000.0;
        let theta_rad = torque_nmm * length / (g_mpa * polar_moment);
        theta_rad.to_degrees()
    });

    let mut warnings = Vec::new();
    if safety_factor < 1.2 {
        warnings.push(format!(
            "Safety factor {safety_factor:.2} is below 1.2; increase diameter or use a stronger material."
        ));
    }

    let twist_text = twist_degrees
        .map(|degrees| format!(", twist {degrees:.3}° over {} mm", length_mm.unwrap_or(0.0)))
        .unwrap_or_default();
    let summary = format!(
        "{diameter_mm} mm {} shaft at {torque_nm} N·m: shear stress {shear_mpa:.3} MPa, von Mises {von_mises_mpa:.3} MPa, safety factor {safety_factor:.2} ({status}){twist_text}.",
        material.name
    );

    let mut inputs = vec![
        field("Torque", format!("{torque_nm}")),
        field("Diameter", format!("{diameter_mm}")),
        field("Material", material.name),
    ];
    if let Some(length) = length_mm {
        inputs.push(field("Length", format!("{length}")));
    }

    let mut outputs = vec![
        output(
            "Polar moment of area (J)",
            format!("{polar_moment:.1}"),
            Some("mm^4"),
        ),
        output("Torsional shear stress", format!("{shear_mpa:.3}"), Some("MPa")),
        output(
            "von Mises equivalent stress",
            format!("{von_mises_mpa:.3}"),
            Some("MPa"),
        ),
        output("Safety factor", format!("{safety_factor:.2}"), None),
        output(
            "Yield strength",
            format!("{:.0}", material.yield_mpa),
            Some("MPa"),
        ),
    ];
    if let Some(degrees) = twist_degrees {
        outputs.push(output("Twist angle", format!("{degrees:.3}"), Some("deg")));
    }

    Ok(CalcResult {
        kind: "shaft_torsion".to_owned(),
        title: format!("Shaft torsion — {diameter_mm} mm {}", material.name),
        standard: "Saint-Venant torsion of a solid circular shaft; von Mises yield criterion"
            .to_owned(),
        status: status.to_owned(),
        summary,
        inputs,
        outputs,
        assumptions: vec![
            MATERIAL_ASSUMPTION.to_owned(),
            "Solid circular shaft, homogeneous linear-elastic material, pure torsion, small twist and uniform torque."
                .to_owned(),
        ],
        warnings,
    })
}

// ---------------------------------------------------------------------------
// Material lookup
// ---------------------------------------------------------------------------

fn evaluate_material_lookup(material_name: &str) -> Result<CalcResult, String> {
    let material = lookup_material(material_name)?;
    let summary = format!(
        "{}: density {:.2} g/cm³, E {:.1} GPa, G {:.1} GPa, ν {:.3}, yield {:.0} MPa, UTS {:.0} MPa.",
        material.name,
        material.density_g_cm3,
        material.e_gpa,
        material.g_gpa,
        material.nu,
        material.yield_mpa,
        material.uts_mpa
    );

    Ok(CalcResult {
        kind: "material_lookup".to_owned(),
        title: format!("Material properties — {}", material.name),
        standard: "Nominal handbook values (room temperature)".to_owned(),
        status: "info".to_owned(),
        summary,
        inputs: vec![field("Material", material_name.trim())],
        outputs: vec![
            output("Canonical grade", material.name, None),
            output(
                "Density",
                format!("{:.2}", material.density_g_cm3),
                Some("g/cm³"),
            ),
            output(
                "Young's modulus (E)",
                format!("{:.1}", material.e_gpa),
                Some("GPa"),
            ),
            output(
                "Shear modulus (G)",
                format!("{:.1}", material.g_gpa),
                Some("GPa"),
            ),
            output(
                "Poisson's ratio (ν)",
                format!("{:.3}", material.nu),
                None,
            ),
            output(
                "Yield strength",
                format!("{:.0}", material.yield_mpa),
                Some("MPa"),
            ),
            output(
                "Ultimate tensile strength",
                format!("{:.0}", material.uts_mpa),
                Some("MPa"),
            ),
        ],
        assumptions: vec![MATERIAL_ASSUMPTION.to_owned()],
        warnings: Vec::new(),
    })
}

// ---------------------------------------------------------------------------
// COTS hardware standards library
// ---------------------------------------------------------------------------

/// The nominal-dimension assumption attached to every COTS handbook lookup.
pub const COTS_ASSUMPTION: &str =
    "Nominal handbook dimensions — verify the supplier drawing or datasheet before fabrication.";

struct NemaSpec {
    size: &'static str,
    face: &'static str,
    bolt_spacing: &'static str,
    mounting: &'static str,
    clearance: Option<&'static str>,
    pilot: &'static str,
    shaft: &'static str,
}

const NEMA_SPECS: &[NemaSpec] = &[
    NemaSpec {
        size: "14",
        face: "35.3 × 35.3",
        bolt_spacing: "26.0 × 26.0",
        mounting: "4× M3",
        clearance: None,
        pilot: "Ø22.0 × 2.0",
        shaft: "Ø5.0",
    },
    NemaSpec {
        size: "17",
        face: "42.3 × 42.3",
        bolt_spacing: "31.0 × 31.0",
        mounting: "4× M3",
        clearance: None,
        pilot: "Ø22.0 × 2.0",
        shaft: "Ø5.0",
    },
    NemaSpec {
        size: "23",
        face: "57.2 × 57.2",
        bolt_spacing: "47.14 × 47.14",
        mounting: "4× M5",
        clearance: Some("5.0 / 5.2"),
        pilot: "Ø38.1 × 1.6",
        shaft: "Ø6.35 (1/4\")",
    },
    NemaSpec {
        size: "34",
        face: "86.0 × 86.0",
        bolt_spacing: "69.6 × 69.6",
        mounting: "4× M6",
        clearance: Some("6.6"),
        pilot: "Ø73.0 × 2.0",
        shaft: "Ø14.0",
    },
];

struct BearingSpec {
    code: &'static str,
    bore: &'static str,
    outside: &'static str,
    width: &'static str,
    radius: &'static str,
}

const BEARING_SPECS: &[BearingSpec] = &[
    BearingSpec { code: "608", bore: "8", outside: "22", width: "7", radius: "0.3" },
    BearingSpec { code: "6000", bore: "10", outside: "26", width: "8", radius: "0.3" },
    BearingSpec { code: "6001", bore: "12", outside: "28", width: "8", radius: "0.3" },
    BearingSpec { code: "6002", bore: "15", outside: "32", width: "9", radius: "0.3" },
    BearingSpec { code: "6004", bore: "20", outside: "42", width: "12", radius: "0.6" },
    BearingSpec { code: "6200", bore: "10", outside: "30", width: "9", radius: "0.6" },
    BearingSpec { code: "6201", bore: "12", outside: "32", width: "10", radius: "0.6" },
    BearingSpec { code: "6202", bore: "15", outside: "35", width: "11", radius: "0.6" },
    BearingSpec { code: "6203", bore: "17", outside: "40", width: "12", radius: "0.6" },
    BearingSpec { code: "6204", bore: "20", outside: "47", width: "14", radius: "1.0" },
    BearingSpec { code: "6205", bore: "25", outside: "52", width: "15", radius: "1.0" },
    BearingSpec { code: "6304", bore: "20", outside: "52", width: "15", radius: "1.1" },
    BearingSpec { code: "6305", bore: "25", outside: "62", width: "17", radius: "1.1" },
];

struct ExtrusionSpec {
    code: &'static str,
    section: &'static str,
    slot: &'static str,
    bore: Option<&'static str>,
    pitch: Option<&'static str>,
}

const EXTRUSION_SPECS: &[ExtrusionSpec] = &[
    ExtrusionSpec { code: "2020", section: "20 × 20", slot: "6", bore: Some("M5"), pitch: None },
    ExtrusionSpec { code: "2040", section: "20 × 40", slot: "6", bore: None, pitch: Some("20") },
    ExtrusionSpec { code: "3030", section: "30 × 30", slot: "8", bore: Some("M8"), pitch: None },
    ExtrusionSpec {
        code: "4040",
        section: "40 × 40",
        slot: "8",
        bore: Some("M8/M10"),
        pitch: None,
    },
    ExtrusionSpec { code: "4080", section: "40 × 80", slot: "8", bore: None, pitch: Some("40") },
];

struct RailSpec {
    code: &'static str,
    dimensions: &'static str,
    pattern: &'static str,
    screw: &'static str,
}

const RAIL_SPECS: &[RailSpec] = &[
    RailSpec {
        code: "MGN9H",
        dimensions: "20 × 39.9 × 10",
        pattern: "15 × 16",
        screw: "M3",
    },
    RailSpec {
        code: "MGN12H",
        dimensions: "27 × 45.4 × 13",
        pattern: "20 × 20",
        screw: "M3",
    },
    RailSpec {
        code: "MGN12C",
        dimensions: "27 × 34.7 × 13",
        pattern: "20 × 15",
        screw: "M3",
    },
    RailSpec {
        code: "MGN15H",
        dimensions: "32 × 58.8 × 16",
        pattern: "25 × 25",
        screw: "M3",
    },
    RailSpec {
        code: "HGH20CA",
        dimensions: "44 × 77.5 × 30",
        pattern: "32 × 36",
        screw: "M5",
    },
];

fn cots_key(text: &str) -> String {
    text.chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .map(|character| character.to_ascii_lowercase())
        .collect()
}

fn cots_token_present(key: &str, token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    let bytes = key.as_bytes();
    let mut offset = 0usize;
    while offset < key.len() {
        let Some(found) = key[offset..].find(token) else {
            return false;
        };
        let start = offset + found;
        let end = start + token.len();
        let before_ok = start == 0 || !bytes[start - 1].is_ascii_digit();
        let after_ok = end == key.len() || !bytes[end].is_ascii_digit();
        if before_ok && after_ok {
            return true;
        }
        offset = end;
    }
    false
}

fn bearing_suffix_supported(suffix: &str) -> bool {
    suffix.is_empty()
        || matches!(suffix, "zz" | "2rs" | "rs" | "2rsh" | "rsh" | "du" | "ddu" | "open")
        || suffix.starts_with("zz")
        || suffix.starts_with("2rs")
        || suffix.starts_with("rs")
        || suffix.starts_with("bearing")
}

fn evaluate_nema(spec: &NemaSpec, part: &str) -> CalcResult {
    let canonical = format!("NEMA {}", spec.size);
    let mut outputs = vec![
        output("Faceplate", spec.face, Some("mm")),
        output("Bolt spacing", spec.bolt_spacing, Some("mm")),
        output("Mounting", spec.mounting, None),
    ];
    if let Some(clearance) = spec.clearance {
        outputs.push(output("Mounting clearance", clearance, Some("mm")));
    }
    outputs.push(output("Pilot boss", spec.pilot, Some("mm")));
    outputs.push(output("Shaft diameter", spec.shaft, Some("mm")));
    let summary = format!(
        "{canonical} stepper motor: faceplate {} mm, bolt spacing {} mm ({}), pilot boss {} mm, shaft {} mm.",
        spec.face, spec.bolt_spacing, spec.mounting, spec.pilot, spec.shaft
    );
    CalcResult {
        kind: "cots_lookup".to_owned(),
        title: format!("COTS standard — {canonical} stepper motor"),
        standard: "NEMA ICS 16 stepper motor mounting dimensions".to_owned(),
        status: "info".to_owned(),
        summary,
        inputs: vec![field("Part", part.trim()), field("Standard", &canonical)],
        outputs,
        assumptions: vec![COTS_ASSUMPTION.to_owned()],
        warnings: Vec::new(),
    }
}

fn evaluate_bearing(spec: &BearingSpec, part: &str) -> CalcResult {
    let dimensions = format!("{} × {} × {}", spec.bore, spec.outside, spec.width);
    let summary = format!(
        "{} deep groove ball bearing: {dimensions} mm (d × D × B), chamfer radius {} mm.",
        spec.code, spec.radius
    );
    CalcResult {
        kind: "cots_lookup".to_owned(),
        title: format!("COTS standard — {} deep groove ball bearing", spec.code),
        standard: "ISO 15 / ISO 492 deep groove ball bearings".to_owned(),
        status: "info".to_owned(),
        summary,
        inputs: vec![
            field("Part", part.trim()),
            field("Standard", spec.code),
        ],
        outputs: vec![
            output("Designation", spec.code, None),
            output("Bore diameter (d)", spec.bore, Some("mm")),
            output("Outside diameter (D)", spec.outside, Some("mm")),
            output("Width (B)", spec.width, Some("mm")),
            output("Chamfer radius (r)", spec.radius, Some("mm")),
            output("Dimensions (d × D × B)", dimensions, Some("mm")),
        ],
        assumptions: vec![COTS_ASSUMPTION.to_owned()],
        warnings: Vec::new(),
    }
}

fn evaluate_extrusion(spec: &ExtrusionSpec, part: &str) -> CalcResult {
    let mut outputs = vec![
        output("Cross-section", spec.section, Some("mm")),
        output("Slot width", spec.slot, Some("mm")),
    ];
    if let Some(bore) = spec.bore {
        outputs.push(output("Center bore", bore, None));
    }
    if let Some(pitch) = spec.pitch {
        outputs.push(output("Hole pitch", pitch, Some("mm")));
    }
    let bore_text = spec
        .bore
        .map(|bore| format!(", {bore} center bore"))
        .unwrap_or_default();
    let pitch_text = spec
        .pitch
        .map(|pitch| format!(", {pitch} mm pitch"))
        .unwrap_or_default();
    let summary = format!(
        "{} T-slot aluminum extrusion: {} mm section, {} mm slot{bore_text}{pitch_text}.",
        spec.code, spec.section, spec.slot
    );
    CalcResult {
        kind: "cots_lookup".to_owned(),
        title: format!("COTS standard — {} T-slot extrusion", spec.code),
        standard: "T-slot aluminum extrusion profile series".to_owned(),
        status: "info".to_owned(),
        summary,
        inputs: vec![field("Part", part.trim()), field("Profile", spec.code)],
        outputs,
        assumptions: vec![COTS_ASSUMPTION.to_owned()],
        warnings: Vec::new(),
    }
}

fn evaluate_rail(spec: &RailSpec, part: &str) -> CalcResult {
    let summary = format!(
        "{} linear rail carriage: {} mm, {} mm mounting pattern, {} screws.",
        spec.code, spec.dimensions, spec.pattern, spec.screw
    );
    CalcResult {
        kind: "cots_lookup".to_owned(),
        title: format!("COTS standard — {} linear rail carriage", spec.code),
        standard: "MGN/HGH linear guide carriage mounting dimensions".to_owned(),
        status: "info".to_owned(),
        summary,
        inputs: vec![field("Part", part.trim()), field("Series", spec.code)],
        outputs: vec![
            output("Carriage dimensions", spec.dimensions, Some("mm")),
            output("Mounting pattern", spec.pattern, Some("mm")),
            output("Mounting screw", spec.screw, None),
        ],
        assumptions: vec![COTS_ASSUMPTION.to_owned()],
        warnings: Vec::new(),
    }
}

fn evaluate_cots_lookup(part: &str) -> Result<CalcResult, String> {
    let trimmed = part.trim();
    if trimmed.is_empty() {
        return Err("part name is required for a COTS lookup".to_owned());
    }
    let raw_key = cots_key(trimmed);
    let key = raw_key.strip_prefix("bearing").unwrap_or(&raw_key);
    let key = key.strip_prefix("skf").unwrap_or(key);

    if let Some(position) = key.find("nema") {
        let rest = &key[position + 4..];
        for spec in NEMA_SPECS {
            if let Some(suffix) = rest.strip_prefix(spec.size) {
                if suffix.chars().next().is_none_or(|character| !character.is_ascii_digit()) {
                    return Ok(evaluate_nema(spec, trimmed));
                }
            }
        }
    }

    for spec in RAIL_SPECS {
        if cots_token_present(key, &cots_key(spec.code)) {
            return Ok(evaluate_rail(spec, trimmed));
        }
    }

    for spec in BEARING_SPECS {
        if let Some(suffix) = key.strip_prefix(spec.code) {
            if bearing_suffix_supported(suffix) {
                return Ok(evaluate_bearing(spec, trimmed));
            }
        }
    }

    for spec in EXTRUSION_SPECS {
        if cots_token_present(key, spec.code) {
            return Ok(evaluate_extrusion(spec, trimmed));
        }
    }

    Err(format!(
        "unknown COTS part '{trimmed}'; supported: NEMA 14/17/23/34, ISO bearings 608/6000–6305, T-slot extrusions 2020/2040/3030/4040/4080, linear rail carriages MGN9H/MGN12H/MGN12C/MGN15H/HGH20CA"
    ))
}

// ---------------------------------------------------------------------------
// Remote reply extraction
// ---------------------------------------------------------------------------

fn object_spans(text: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut start: Option<usize> = None;
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for (index, character) in text.char_indices() {
        if let Some(begin) = start {
            if in_string {
                if escaped {
                    escaped = false;
                } else if character == '\\' {
                    escaped = true;
                } else if character == '"' {
                    in_string = false;
                }
                continue;
            }
            match character {
                '"' => in_string = true,
                '{' => depth += 1,
                '}' => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        let end = index + character.len_utf8();
                        spans.push((begin, end));
                        start = None;
                    }
                }
                _ => {}
            }
        } else if character == '{' {
            start = Some(index);
            depth = 1;
            in_string = false;
            escaped = false;
        }
    }
    spans
}

#[derive(Clone, Copy)]
struct FencedRange {
    full_start: usize,
    full_end: usize,
    content_start: usize,
    content_end: usize,
}

fn fenced_ranges(text: &str) -> Vec<FencedRange> {
    let bytes = text.as_bytes();
    let mut ranges = Vec::new();
    let mut index = 0usize;
    while let Some(opening) = find_bytes(bytes, b"```", index) {
        let Some(closing) = find_bytes(bytes, b"```", opening + 3) else {
            // An unclosed fence runs to the end of the reply. The end is a
            // valid UTF-8 boundary; never trim three bytes here because the
            // reply may end with multi-byte characters.
            ranges.push(FencedRange {
                full_start: opening,
                full_end: bytes.len(),
                content_start: opening + 3,
                content_end: bytes.len(),
            });
            break;
        };
        ranges.push(FencedRange {
            full_start: opening,
            full_end: closing + 3,
            content_start: opening + 3,
            content_end: closing,
        });
        index = closing + 3;
    }
    ranges
}

fn find_bytes(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if from >= haystack.len() || needle.is_empty() {
        return None;
    }
    haystack[from..]
        .windows(needle.len())
        .position(|window| window == needle)
        .map(|offset| from + offset)
}

fn object_contains_forbidden_key(value: &serde_json::Value) -> bool {
    match value {
        serde_json::Value::Object(map) => {
            map.iter().any(|(key, child)| {
                matches!(key.as_str(), "script" | "template" | "assembly_plan")
                    || object_contains_forbidden_key(child)
            })
        }
        serde_json::Value::Array(items) => items.iter().any(object_contains_forbidden_key),
        _ => false,
    }
}

fn candidate_object_texts(reply: &str) -> Vec<String> {
    let mut candidates = Vec::new();
    let fences = fenced_ranges(reply);
    for range in &fences {
        let content = &reply[range.content_start..range.content_end];
        for (object_start, object_end) in object_spans(content) {
            candidates.push(content[object_start..object_end].to_owned());
        }
    }
    let mut in_fence = vec![false; reply.len()];
    for range in &fences {
        for flag in in_fence
            .iter_mut()
            .take(range.full_end.min(reply.len()))
            .skip(range.full_start.min(reply.len()))
        {
            *flag = true;
        }
    }
    for (object_start, object_end) in object_spans(reply) {
        if in_fence
            .get(object_start)
            .copied()
            .unwrap_or(false)
        {
            continue;
        }
        candidates.push(reply[object_start..object_end].to_owned());
    }
    candidates
}

/// Extract one `{"calc": { ... }}` request from a model reply.
///
/// A reply that also carries a design payload (`script`, `template` or
/// `assembly_plan`) is rejected: calc blocks are never combined with a design.
#[must_use]
pub fn extract_calc_request(reply: &str) -> Option<CalcRequest> {
    let candidates = candidate_object_texts(reply);
    let mut values = Vec::new();
    for candidate in candidates {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&candidate) {
            if object_contains_forbidden_key(&value) {
                return None;
            }
            values.push(value);
        }
    }
    let mut calc_value: Option<serde_json::Value> = None;
    for value in values {
        let serde_json::Value::Object(map) = value else {
            continue;
        };
        if let Some(calc) = map.get("calc") {
            if !calc.is_object() {
                return None;
            }
            calc_value = Some(calc.clone());
            break;
        }
    }
    let calc = calc_value?;
    serde_json::from_value::<CalcRequest>(calc).ok()
}

/// Remove the calc JSON block (fenced or bare) from a reply's prose.
#[must_use]
pub fn strip_calc_json_block(reply: &str) -> String {
    let mut remaining = reply.to_owned();
    // Remove fenced calc blocks first, from the end so offsets stay valid.
    let fences = fenced_ranges(&remaining);
    for range in fences.iter().rev() {
        let content = &remaining[range.content_start..range.content_end];
        if content.contains("\"calc\"") {
            remaining.replace_range(
                range.full_start..range.full_end.min(remaining.len()),
                "",
            );
        }
    }
    // Remove any bare top-level object carrying a calc key.
    loop {
        let mut removed = false;
        for (object_start, object_end) in object_spans(&remaining) {
            let candidate = &remaining[object_start..object_end];
            if let Ok(serde_json::Value::Object(map)) =
                serde_json::from_str::<serde_json::Value>(candidate)
            {
                if map.contains_key("calc") {
                    remaining.replace_range(object_start..object_end, "");
                    removed = true;
                    break;
                }
            }
        }
        if !removed {
            break;
        }
    }
    remaining.trim().to_owned()
}

// ---------------------------------------------------------------------------
// Local deterministic prompt parsing
// ---------------------------------------------------------------------------

fn parse_first_number_after_mm(prompt: &str) -> Option<f64> {
    let pattern = regex::Regex::new(r"(?i)(\d+(?:\.\d+)?)\s*mm\b").ok()?;
    pattern
        .captures(prompt)
        .and_then(|captures| captures.get(1))
        .and_then(|matched| matched.as_str().parse::<f64>().ok())
}

fn parse_any_number(prompt: &str) -> Option<f64> {
    let pattern = regex::Regex::new(r"(?i)\b(\d+(?:\.\d+)?)\b").ok()?;
    pattern
        .captures(prompt)
        .and_then(|captures| captures.get(1))
        .and_then(|matched| matched.as_str().parse::<f64>().ok())
}

fn length_to_mm(number: f64, unit: &str) -> Option<f64> {
    if !number.is_finite() || number <= 0.0 {
        return None;
    }
    match unit.to_ascii_lowercase().as_str() {
        "mm" => Some(number),
        "m" | "meter" | "meters" | "metre" | "metres" => Some(number * 1000.0),
        _ => None,
    }
}

fn length_from_captures(captures: &regex::Captures<'_>) -> Option<f64> {
    let number = captures.get(1)?.as_str().parse::<f64>().ok()?;
    let unit = captures.get(2)?.as_str();
    length_to_mm(number, unit)
}

fn mask_byte_range(text: &str, range: std::ops::Range<usize>) -> String {
    let mut bytes = text.as_bytes().to_vec();
    let start = range.start.min(bytes.len());
    let end = range.end.min(bytes.len());
    for byte in &mut bytes[start..end] {
        *byte = b' ';
    }
    String::from_utf8(bytes).unwrap_or_else(|_| text.to_owned())
}

fn has_unresolved_material_keyword(text: &str) -> bool {
    let lower = text.to_lowercase();
    [
        "steel",
        "stainless",
        "aluminum",
        "aluminium",
        "metal",
        "alloy",
        "iron",
        "copper",
        "brass",
        "plastic",
    ]
    .iter()
    .any(|keyword| contains_word_phrase(&lower, keyword))
}

fn resolve_prompt_material(prompt: &str) -> Option<String> {
    match find_material_in_text(prompt) {
        Some(name) => Some(name.to_owned()),
        None if has_unresolved_material_keyword(prompt) => None,
        None => Some("6061-T6".to_owned()),
    }
}

fn parse_iso_prompt(prompt: &str) -> Option<CalcRequest> {
    let pattern = regex::Regex::new(
        r"(?i)\b(H7|H8|H9|G7|JS7)\s*/\s*(g6|f7|h6|h7|js6|k6|m6|n6|p6|r6)\b",
    )
    .ok()?;
    let captures = pattern.captures(prompt)?;
    let hole = captures.get(1)?.as_str().to_ascii_uppercase();
    let shaft = captures.get(2)?.as_str().to_ascii_lowercase();
    let cleaned = regex::Regex::new(r"(?i)\biso\s*286(?:-\d+)?\b")
        .ok()?
        .replace_all(prompt, " ")
        .into_owned();
    let nominal = parse_first_number_after_mm(&cleaned).or_else(|| parse_any_number(&cleaned))?;
    Some(CalcRequest::IsoFit {
        nominal_mm: nominal,
        hole_class: hole,
        shaft_class: shaft,
    })
}

fn parse_bolt_prompt(prompt: &str) -> Option<CalcRequest> {
    let lower = prompt.to_lowercase();
    if !(lower.contains("clearance")
        || lower.contains("bolt")
        || lower.contains("counterbore")
        || lower.contains("tap drill"))
    {
        return None;
    }
    let pattern = regex::Regex::new(r"(?i)\bm(2\.5|2|3|4|5|6|8|10|12|16|20|24)\b").ok()?;
    let captures = pattern.captures(prompt)?;
    let size = format!("M{}", captures.get(1)?.as_str());
    let fit = if regex::Regex::new(r"(?i)\bfine\b")
        .ok()
        .is_some_and(|regex| regex.is_match(prompt))
    {
        "fine"
    } else if regex::Regex::new(r"(?i)\bcoarse\b")
        .ok()
        .is_some_and(|regex| regex.is_match(prompt))
    {
        "coarse"
    } else {
        "medium"
    };
    Some(CalcRequest::BoltClearance {
        metric_size: size,
        fit: fit.to_owned(),
    })
}

fn parse_torque_value(prompt: &str) -> Option<f64> {
    let unit_pattern = regex::Regex::new(
        r"(?i)(\d+(?:\.\d+)?)\s*(?:nm|n\s*[·•\-]\s*m|n\s*m)\b",
    )
    .ok()?;
    if let Some(captures) = unit_pattern.captures(prompt) {
        if let Some(value) = captures
            .get(1)
            .and_then(|matched| matched.as_str().parse::<f64>().ok())
        {
            return Some(value);
        }
    }
    let label_pattern =
        regex::Regex::new(r"(?i)torque\s*(?:of|=|:|is)?\s*(\d+(?:\.\d+)?)").ok()?;
    label_pattern
        .captures(prompt)
        .and_then(|captures| captures.get(1))
        .and_then(|matched| matched.as_str().parse::<f64>().ok())
}

fn parse_torsion_length_match(prompt: &str) -> Option<(f64, std::ops::Range<usize>)> {
    let after = regex::Regex::new(
        r"(?i)\b(\d+(?:\.\d+)?)\s*(mm|m|meters?|metres?)\s*(?:long|in length)\b",
    )
    .ok()?;
    if let Some(captures) = after.captures(prompt) {
        let whole = captures.get(0)?;
        if let Some(value) = length_from_captures(&captures) {
            return Some((value, whole.start()..whole.end()));
        }
    }
    let before = regex::Regex::new(
        r"(?i)\b(?:length|long|len|l)\s*(?:of|=|:|is)?\s*(\d+(?:\.\d+)?)\s*(mm|m|meters?|metres?)\b",
    )
    .ok()?;
    if let Some(captures) = before.captures(prompt) {
        let whole = captures.get(0)?;
        if let Some(value) = length_from_captures(&captures) {
            return Some((value, whole.start()..whole.end()));
        }
    }
    None
}

fn parse_torsion_prompt(prompt: &str) -> Option<CalcRequest> {
    let torque = parse_torque_value(prompt)?;
    if torque <= 0.0 {
        return None;
    }
    let length_match = parse_torsion_length_match(prompt);
    let masked = match &length_match {
        Some((_, range)) => mask_byte_range(prompt, range.clone()),
        None => prompt.to_owned(),
    };
    let diameter = parse_first_number_after_mm(&masked)?;
    let length = length_match.map(|(value, _)| value);
    let material = resolve_prompt_material(prompt)?;
    Some(CalcRequest::ShaftTorsion {
        torque_nm: torque,
        diameter_mm: diameter,
        length_mm: length,
        material,
    })
}

fn parse_beam_length(masked: &str) -> Option<f64> {
    let after = regex::Regex::new(
        r"(?i)\b(\d+(?:\.\d+)?)\s*(mm|m|meters?|metres?)\s*(?:long|in length|span)\b",
    )
    .ok()?;
    if let Some(captures) = after.captures(masked)
        && let Some(value) = length_from_captures(&captures)
    {
        return Some(value);
    }
    let before = regex::Regex::new(
        r"(?i)\b(?:length|span|long)\s*(?:of|=|:|is)?\s*(\d+(?:\.\d+)?)\s*(mm|m|meters?|metres?)\b",
    )
    .ok()?;
    if let Some(captures) = before.captures(masked)
        && let Some(value) = length_from_captures(&captures)
    {
        return Some(value);
    }
    let any = regex::Regex::new(r"(?i)\b(\d+(?:\.\d+)?)\s*(mm|m|meters?|metres?)\b").ok()?;
    let captures = any.captures(masked)?;
    length_from_captures(&captures)
}

fn parse_beam_prompt(prompt: &str) -> Option<CalcRequest> {
    let lower = prompt.to_lowercase();
    let support = if lower.contains("cantilever") {
        "cantilever"
    } else if lower.contains("simply supported")
        || lower.contains("simply_supported")
        || lower.contains("simply-supported")
        || lower.contains("simple support")
    {
        "simply_supported"
    } else {
        return None;
    };
    let load_pattern = regex::Regex::new(r"(?i)(\d+(?:\.\d+)?)\s*n\b").ok()?;
    let load_n = load_pattern
        .captures(prompt)
        .and_then(|captures| captures.get(1))
        .and_then(|matched| matched.as_str().parse::<f64>().ok())?;
    let section_pattern = regex::Regex::new(
        r"(?i)(\d+(?:\.\d+)?)\s*(?:x|×|by)\s*(\d+(?:\.\d+)?)(?:\s*(?:mm|m|meters?|metres?)\b)?",
    )
    .ok()?;
    let (width_mm, thickness_mm, masked) =
        if let Some(captures) = section_pattern.captures(prompt) {
            let whole = captures.get(0)?;
            let width = captures.get(1)?.as_str().parse::<f64>().ok()?;
            let thickness = captures.get(2)?.as_str().parse::<f64>().ok()?;
            (
                width,
                thickness,
                mask_byte_range(prompt, whole.start()..whole.end()),
            )
        } else {
            let width_pattern = regex::Regex::new(
                r"(?i)\bwidth\s*(?:of|=|:|is)?\s*(\d+(?:\.\d+)?)(?:\s*(?:mm|m|meters?|metres?)\b)?",
            )
            .ok()?;
            let thickness_pattern = regex::Regex::new(
                r"(?i)\b(?:thickness|height)\s*(?:of|=|:|is)?\s*(\d+(?:\.\d+)?)(?:\s*(?:mm|m|meters?|metres?)\b)?",
            )
            .ok()?;
            let width_captures = width_pattern.captures(prompt)?;
            let thickness_captures = thickness_pattern.captures(prompt)?;
            let width_whole = width_captures.get(0)?;
            let thickness_whole = thickness_captures.get(0)?;
            let width = width_captures.get(1)?.as_str().parse::<f64>().ok()?;
            let thickness = thickness_captures.get(1)?.as_str().parse::<f64>().ok()?;
            let masked = mask_byte_range(prompt, width_whole.start()..width_whole.end());
            let masked = mask_byte_range(&masked, thickness_whole.start()..thickness_whole.end());
            (width, thickness, masked)
        };
    let length_mm = parse_beam_length(&masked)?;
    let material = resolve_prompt_material(prompt)?;
    Some(CalcRequest::BeamBending {
        support: support.to_owned(),
        load_n,
        length_mm,
        width_mm,
        thickness_mm,
        material,
    })
}

fn parse_material_prompt(prompt: &str) -> Option<CalcRequest> {
    let lower = prompt.to_lowercase();
    let has_lookup_keyword = lower.contains("propert")
        || lower.contains("material")
        || lower.contains("lookup")
        || lower.contains("handbook")
        || lower.contains("datasheet")
        || lower.contains("data sheet")
        || lower.contains("density")
        || lower.contains("modulus")
        || lower.contains("yield")
        || lower.contains("tensile")
        || lower.contains("strength");
    let material = find_material_in_text(prompt)?;
    let word_count = prompt.split_whitespace().count();
    if has_lookup_keyword || word_count <= 3 {
        Some(CalcRequest::MaterialLookup {
            material: material.to_owned(),
        })
    } else {
        None
    }
}

fn followed_by_physical_unit(prompt: &str, match_end: usize) -> bool {
    let tail = prompt[match_end..].trim_start();
    let unit: String = tail
        .chars()
        .take_while(|character| character.is_ascii_alphabetic() || *character == '°')
        .map(|character| character.to_ascii_lowercase())
        .collect();
    matches!(
        unit.as_str(),
        "mm" | "cm"
            | "m"
            | "in"
            | "inch"
            | "inches"
            | "rpm"
            | "n"
            | "kn"
            | "nm"
            | "mpa"
            | "gpa"
            | "kpa"
            | "pa"
            | "kg"
            | "g"
            | "lb"
            | "lbs"
            | "hz"
            | "v"
            | "mv"
            | "a"
            | "ma"
            | "w"
            | "kw"
            | "deg"
            | "°"
            | "°c"
            | "c"
    )
}

fn has_word(lower: &str, candidate: &str) -> bool {
    lower
        .split(|character: char| !character.is_ascii_alphanumeric() && character != '-')
        .any(|word| word == candidate)
}

fn parse_cots_prompt(prompt: &str) -> Option<CalcRequest> {
    let lower = prompt.to_lowercase();
    let word_count = prompt.split_whitespace().count();

    let has_lookup_intent = [
        "dimension",
        "dimensions",
        "spec",
        "specs",
        "datasheet",
        "bolt pattern",
        "bolt spacing",
        "mounting pattern",
        "footprint",
        "lookup",
        "standard",
        "what is",
        "what are",
        "table",
    ]
    .iter()
    .any(|keyword| lower.contains(keyword));

    let has_design_intent = [
        "design",
        "make",
        "build",
        "create",
        "model",
        "draw",
        "generate",
        "extrude",
        "bracket",
        "plate",
        "housing",
        "enclosure",
        "adapter",
        "mount",
        "flange",
        "block",
        "holder",
        "clamp",
        "frame",
        "case",
        "cover",
        "fixture",
    ]
    .iter()
    .any(|word| has_word(&lower, word));

    if has_design_intent && !has_lookup_intent {
        return None;
    }

    if let Some(captures) = regex::Regex::new(r"(?i)\bnema[\s\-_]*(14|17|23|34)\b")
        .ok()?
        .captures(prompt)
    {
        if has_lookup_intent || word_count <= 4 {
            return Some(CalcRequest::CotsLookup {
                part: captures.get(0)?.as_str().trim().to_owned(),
            });
        }
    }
    if let Some(captures) = regex::Regex::new(r"(?i)\b(mgn9h|mgn12h|mgn12c|mgn15h|hgh20ca)\b")
        .ok()?
        .captures(prompt)
    {
        if has_lookup_intent || word_count <= 4 {
            return Some(CalcRequest::CotsLookup {
                part: captures.get(1)?.as_str().to_owned(),
            });
        }
    }
    let bearing = regex::Regex::new(
        r"(?i)\b(608|6000|6001|6002|6004|6200|6201|6202|6203|6204|6205|6304|6305)(?:[\s\-_]?(?:zz|2rs1?|2rsh|rs1?|du|ddu|open))?\b",
    )
    .ok()?;
    if let Some(captures) = bearing.captures(prompt) {
        let matched = captures.get(0)?;
        if !followed_by_physical_unit(prompt, matched.end()) {
            let has_context = ["bearing", "ball", "skf", "nsk", "fag", "iso", "dimension", "spec"]
                .iter()
                .any(|keyword| lower.contains(keyword));
            if has_context || word_count == 1 {
                return Some(CalcRequest::CotsLookup {
                    part: matched.as_str().trim().to_owned(),
                });
            }
        }
    }
    let extrusion = regex::Regex::new(r"(?i)\b(2020|2040|3030|4040|4080)\b").ok()?;
    if let Some(captures) = extrusion.captures(prompt) {
        let matched = captures.get(1)?;
        if !followed_by_physical_unit(prompt, matched.end()) {
            let has_extrusion_context = [
                "extrusion",
                "t-slot",
                "tslot",
                "v-slot",
                "vslot",
                "profile",
            ]
            .iter()
            .any(|keyword| lower.contains(keyword));
            let short_aluminum = word_count <= 4
                && (lower.contains("aluminum") || lower.contains("aluminium"));
            if has_extrusion_context || short_aluminum || word_count == 1 {
                return Some(CalcRequest::CotsLookup {
                    part: matched.as_str().to_owned(),
                });
            }
        }
    }
    None
}

/// Parse a clear local engineering prompt and evaluate it deterministically.
///
/// Returns `None` when the prompt does not clearly name a supported
/// calculation, or when the named inputs make the calculation invalid.
#[must_use]
pub fn try_local_calc(prompt: &str) -> Option<CalcResult> {
    let request = parse_iso_prompt(prompt)
        .or_else(|| parse_bolt_prompt(prompt))
        .or_else(|| parse_beam_prompt(prompt))
        .or_else(|| parse_torsion_prompt(prompt))
        .or_else(|| parse_cots_prompt(prompt))
        .or_else(|| parse_material_prompt(prompt))?;
    evaluate(&request).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn find_output<'a>(result: &'a CalcResult, label: &str, unit: Option<&str>) -> &'a CalcOutput {
        result
            .outputs
            .iter()
            .find(|output| output.label == label && output.unit.as_deref() == unit)
            .unwrap_or_else(|| panic!("missing output {label} {unit:?} in {:?}", result.outputs))
    }

    #[test]
    fn wire_contract_serializes_tagged_requests_and_results() {
        let request: CalcRequest = serde_json::from_str(
            r#"{"kind":"iso_fit","nominal_mm":20,"hole_class":"H7","shaft_class":"g6"}"#,
        )
        .unwrap();
        assert_eq!(
            request,
            CalcRequest::IsoFit {
                nominal_mm: 20.0,
                hole_class: "H7".to_owned(),
                shaft_class: "g6".to_owned(),
            }
        );
        let bolt: CalcRequest =
            serde_json::from_str(r#"{"kind":"bolt_clearance","metric_size":"M6"}"#).unwrap();
        assert_eq!(
            bolt,
            CalcRequest::BoltClearance {
                metric_size: "M6".to_owned(),
                fit: "medium".to_owned(),
            }
        );
        let beam: CalcRequest = serde_json::from_str(
            r#"{"kind":"beam_bending","support":"cantilever","load_n":200,"length_mm":60,"width_mm":40,"thickness_mm":6}"#,
        )
        .unwrap();
        assert_eq!(
            beam,
            CalcRequest::BeamBending {
                support: "cantilever".to_owned(),
                load_n: 200.0,
                length_mm: 60.0,
                width_mm: 40.0,
                thickness_mm: 6.0,
                material: "6061-T6".to_owned(),
            }
        );
        let torsion: CalcRequest = serde_json::from_str(
            r#"{"kind":"shaft_torsion","torque_nm":45,"diameter_mm":12}"#,
        )
        .unwrap();
        assert_eq!(
            torsion,
            CalcRequest::ShaftTorsion {
                torque_nm: 45.0,
                diameter_mm: 12.0,
                length_mm: None,
                material: "6061-T6".to_owned(),
            }
        );
        let result = evaluate(&request).unwrap();
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["kind"], "iso_fit");
        assert!(value["outputs"].is_array());
        assert!(value.get("warnings").is_some());
    }

    #[test]
    fn iso_fit_20_h7_g6_is_clearance_with_handbook_limits() {
        let result = evaluate(&CalcRequest::IsoFit {
            nominal_mm: 20.0,
            hole_class: "H7".to_owned(),
            shaft_class: "g6".to_owned(),
        })
        .unwrap();
        assert_eq!(result.kind, "iso_fit");
        assert_eq!(result.status, "info");
        assert_eq!(find_output(&result, "Hole min", Some("mm")).value, "20.000");
        assert_eq!(find_output(&result, "Hole max", Some("mm")).value, "20.021");
        assert_eq!(find_output(&result, "Shaft min", Some("mm")).value, "19.980");
        assert_eq!(find_output(&result, "Shaft max", Some("mm")).value, "19.993");
        assert_eq!(
            find_output(&result, "Min clearance / Max interference", Some("µm")).value,
            "7.0"
        );
        assert_eq!(
            find_output(&result, "Max clearance / Min interference", Some("µm")).value,
            "41.0"
        );
        assert_eq!(find_output(&result, "Fit type", None).value, "Clearance fit");
        assert!(result.assumptions.contains(&MATERIAL_ASSUMPTION.to_owned()));
    }

    #[test]
    fn iso_fit_r6_50mm_uses_34um_lower_deviation() {
        let result = evaluate(&CalcRequest::IsoFit {
            nominal_mm: 50.0,
            hole_class: "H7".to_owned(),
            shaft_class: "r6".to_owned(),
        })
        .unwrap();
        assert_eq!(result.kind, "iso_fit");
        assert_eq!(find_output(&result, "Hole min", Some("mm")).value, "50.000");
        assert_eq!(find_output(&result, "Hole max", Some("mm")).value, "50.025");
        assert_eq!(find_output(&result, "Shaft min", Some("mm")).value, "50.034");
        assert_eq!(find_output(&result, "Shaft max", Some("mm")).value, "50.050");
        assert_eq!(r_shaft_deviation(50.0), 34.0);
        assert_eq!(r_shaft_deviation(40.0), 34.0);
        assert_eq!(r_shaft_deviation(35.0), 34.0);
        assert_eq!(r_shaft_deviation(30.0), 28.0);
        assert_eq!(r_shaft_deviation(65.0), 41.0);
    }

    #[test]
    fn iso_fit_transition_and_interference_and_case_insensitive_classes() {
        let transition = evaluate(&CalcRequest::IsoFit {
            nominal_mm: 30.0,
            hole_class: "h7".to_owned(),
            shaft_class: "JS6".to_owned(),
        })
        .unwrap();
        assert_eq!(find_output(&transition, "Fit type", None).value, "Transition fit");
        assert_eq!(
            find_output(&transition, "Hole min", Some("mm")).value,
            "30.000"
        );
        assert_eq!(
            find_output(&transition, "Hole max", Some("mm")).value,
            "30.021"
        );
        assert_eq!(
            find_output(&transition, "Shaft min", Some("mm")).value,
            "29.994"
        );
        assert_eq!(
            find_output(&transition, "Shaft max", Some("mm")).value,
            "30.006"
        );

        let interference = evaluate(&CalcRequest::IsoFit {
            nominal_mm: 20.0,
            hole_class: "H7".to_owned(),
            shaft_class: "p6".to_owned(),
        })
        .unwrap();
        assert_eq!(
            find_output(&interference, "Fit type", None).value,
            "Interference fit"
        );
        assert_eq!(
            find_output(&interference, "Min clearance / Max interference", Some("µm")).value,
            "-35.0"
        );
        assert_eq!(
            find_output(&interference, "Max clearance / Min interference", Some("µm")).value,
            "-1.0"
        );
        assert!(interference.warnings.iter().any(|warning| warning.contains("Interference")));
    }

    #[test]
    fn iso_fit_boundaries_and_errors() {
        assert!(evaluate(&CalcRequest::IsoFit {
            nominal_mm: 1.0,
            hole_class: "G7".to_owned(),
            shaft_class: "f7".to_owned(),
        })
        .is_ok());
        assert!(evaluate(&CalcRequest::IsoFit {
            nominal_mm: 500.0,
            hole_class: "H9".to_owned(),
            shaft_class: "r6".to_owned(),
        })
        .is_ok());
        assert!(evaluate(&CalcRequest::IsoFit {
            nominal_mm: 0.5,
            hole_class: "H7".to_owned(),
            shaft_class: "g6".to_owned(),
        })
        .is_err());
        assert!(evaluate(&CalcRequest::IsoFit {
            nominal_mm: 501.0,
            hole_class: "H7".to_owned(),
            shaft_class: "g6".to_owned(),
        })
        .is_err());
        assert!(evaluate(&CalcRequest::IsoFit {
            nominal_mm: f64::NAN,
            hole_class: "H7".to_owned(),
            shaft_class: "g6".to_owned(),
        })
        .is_err());
        assert!(evaluate(&CalcRequest::IsoFit {
            nominal_mm: 20.0,
            hole_class: "X7".to_owned(),
            shaft_class: "g6".to_owned(),
        })
        .is_err());
        assert!(evaluate(&CalcRequest::IsoFit {
            nominal_mm: 20.0,
            hole_class: "H7".to_owned(),
            shaft_class: "s6".to_owned(),
        })
        .is_err());
    }

    #[test]
    fn bolt_clearance_m6_medium_matches_iso_tables() {
        let result = evaluate(&CalcRequest::BoltClearance {
            metric_size: "m6".to_owned(),
            fit: "medium".to_owned(),
        })
        .unwrap();
        assert_eq!(result.kind, "bolt_clearance");
        assert_eq!(result.status, "info");
        assert_eq!(
            find_output(&result, "Clearance hole (fine)", Some("mm")).value,
            "6.4"
        );
        assert_eq!(
            find_output(&result, "Clearance hole (medium)", Some("mm")).value,
            "6.6"
        );
        assert_eq!(
            find_output(&result, "Clearance hole (coarse)", Some("mm")).value,
            "7.0"
        );
        assert_eq!(
            find_output(&result, "Selected clearance hole", Some("mm")).value,
            "6.6"
        );
        assert_eq!(
            find_output(&result, "Coarse thread pitch", Some("mm")).value,
            "1.00"
        );
        assert_eq!(
            find_output(&result, "Standard tap drill", Some("mm")).value,
            "5.00"
        );
        assert_eq!(
            find_output(&result, "ISO 4762 head diameter", Some("mm")).value,
            "10.0"
        );
        assert_eq!(
            find_output(&result, "ISO 4762 head height", Some("mm")).value,
            "6.0"
        );
        assert_eq!(
            find_output(&result, "Recommended counterbore diameter", Some("mm")).value,
            "11.0"
        );
        assert_eq!(
            find_output(&result, "Recommended counterbore depth", Some("mm")).value,
            "6.5"
        );
    }

    #[test]
    fn bolt_clearance_all_sizes_and_errors() {
        for size in [
            "M2", "M2.5", "M3", "M4", "M5", "M6", "M8", "M10", "M12", "M16", "M20", "M24",
        ] {
            for fit in ["fine", "medium", "coarse"] {
                let result = evaluate(&CalcRequest::BoltClearance {
                    metric_size: size.to_owned(),
                    fit: fit.to_owned(),
                })
                .unwrap();
                assert_eq!(result.kind, "bolt_clearance");
            }
        }
        let fine = evaluate(&CalcRequest::BoltClearance {
            metric_size: "M8".to_owned(),
            fit: "fine".to_owned(),
        })
        .unwrap();
        assert_eq!(
            find_output(&fine, "Selected clearance hole", Some("mm")).value,
            "8.4"
        );
        assert!(evaluate(&CalcRequest::BoltClearance {
            metric_size: "M7".to_owned(),
            fit: "medium".to_owned(),
        })
        .is_err());
        assert!(evaluate(&CalcRequest::BoltClearance {
            metric_size: "M6".to_owned(),
            fit: "loose".to_owned(),
        })
        .is_err());
    }

    #[test]
    fn beam_bending_cantilever_and_simply_supported() {
        let cantilever = evaluate(&CalcRequest::BeamBending {
            support: "cantilever".to_owned(),
            load_n: 200.0,
            length_mm: 60.0,
            width_mm: 40.0,
            thickness_mm: 6.0,
            material: "6061-T6".to_owned(),
        })
        .unwrap();
        assert_eq!(cantilever.kind, "beam_bending");
        assert_eq!(cantilever.status, "pass");
        assert_eq!(
            find_output(&cantilever, "Second moment of area (I)", Some("mm^4")).value,
            "720.0"
        );
        assert_eq!(
            find_output(&cantilever, "Max bending moment", Some("N·mm")).value,
            "12000.000"
        );
        assert_eq!(
            find_output(&cantilever, "Bending stress", Some("MPa")).value,
            "50.000"
        );
        assert_eq!(
            find_output(&cantilever, "Deflection", Some("mm")).value,
            "0.290"
        );
        assert_eq!(
            find_output(&cantilever, "Safety factor", None).value,
            "5.52"
        );

        let supported = evaluate(&CalcRequest::BeamBending {
            support: "simply supported".to_owned(),
            load_n: 200.0,
            length_mm: 60.0,
            width_mm: 40.0,
            thickness_mm: 6.0,
            material: "mild steel".to_owned(),
        })
        .unwrap();
        assert_eq!(
            find_output(&supported, "Max bending moment", Some("N·mm")).value,
            "3000.000"
        );
        assert_eq!(
            find_output(&supported, "Bending stress", Some("MPa")).value,
            "12.500"
        );
        assert_eq!(
            find_output(&supported, "Deflection", Some("mm")).value,
            "0.006"
        );
        assert_eq!(supported.status, "pass");
    }

    #[test]
    fn beam_and_torsion_reject_stress_underflow() {
        let beam = evaluate(&CalcRequest::BeamBending {
            support: "cantilever".to_owned(),
            load_n: 200.0,
            length_mm: 60.0,
            width_mm: 1e150,
            thickness_mm: 1e150,
            material: "6061-T6".to_owned(),
        });
        assert_eq!(
            beam.unwrap_err(),
            "calculated stress underflowed to zero; check load and dimensions"
        );
        let shaft = evaluate(&CalcRequest::ShaftTorsion {
            torque_nm: 45.0,
            diameter_mm: 1e150,
            length_mm: None,
            material: "4140".to_owned(),
        });
        assert_eq!(
            shaft.unwrap_err(),
            "calculated stress underflowed to zero; check load and dimensions"
        );
    }

    #[test]
    fn beam_bending_status_thresholds_and_invalid_inputs() {
        // 1018 yield 370 MPa: stress 200 MPa gives SF 1.85 -> caution; 400 MPa -> fail.
        let caution = evaluate(&CalcRequest::BeamBending {
            support: "cantilever".to_owned(),
            load_n: 200.0,
            length_mm: 60.0,
            width_mm: 10.0,
            thickness_mm: 6.0,
            material: "1018".to_owned(),
        })
        .unwrap();
        assert_eq!(caution.status, "caution");
        assert_eq!(
            find_output(&caution, "Bending stress", Some("MPa")).value,
            "200.000"
        );

        let fail = evaluate(&CalcRequest::BeamBending {
            support: "cantilever".to_owned(),
            load_n: 400.0,
            length_mm: 60.0,
            width_mm: 10.0,
            thickness_mm: 6.0,
            material: "1018".to_owned(),
        })
        .unwrap();
        assert_eq!(fail.status, "fail");

        for (support, load, length, width, thickness, material) in [
            ("fixed", 200.0, 60.0, 40.0, 6.0, "6061-T6"),
            ("cantilever", -1.0, 60.0, 40.0, 6.0, "6061-T6"),
            ("cantilever", 200.0, 0.0, 40.0, 6.0, "6061-T6"),
            ("cantilever", 200.0, 60.0, f64::INFINITY, 6.0, "6061-T6"),
            ("cantilever", 200.0, 60.0, 40.0, -6.0, "6061-T6"),
            ("cantilever", 200.0, 60.0, 40.0, 6.0, "unobtainium"),
        ] {
            assert!(
                evaluate(&CalcRequest::BeamBending {
                    support: support.to_owned(),
                    load_n: load,
                    length_mm: length,
                    width_mm: width,
                    thickness_mm: thickness,
                    material: material.to_owned(),
                })
                .is_err()
            );
        }
    }

    #[test]
    fn shaft_torsion_with_and_without_twist() {
        let result = evaluate(&CalcRequest::ShaftTorsion {
            torque_nm: 45.0,
            diameter_mm: 12.0,
            length_mm: None,
            material: "4140".to_owned(),
        })
        .unwrap();
        assert_eq!(result.kind, "shaft_torsion");
        assert_eq!(result.status, "pass");
        assert!(
            find_output(&result, "Torsional shear stress", Some("MPa"))
                .value
                .starts_with("132.6")
        );
        assert!(
            find_output(&result, "von Mises equivalent stress", Some("MPa"))
                .value
                .starts_with("229.7")
        );
        assert!(find_output(&result, "Safety factor", None).value.starts_with("2.85"));
        assert!(
            result
                .outputs
                .iter()
                .all(|output| output.label != "Twist angle")
        );

        let with_length = evaluate(&CalcRequest::ShaftTorsion {
            torque_nm: 45.0,
            diameter_mm: 12.0,
            length_mm: Some(200.0),
            material: "4140 steel".to_owned(),
        })
        .unwrap();
        assert_eq!(
            find_output(&with_length, "Polar moment of area (J)", Some("mm^4")).value,
            "2035.8"
        );
        assert!(
            find_output(&with_length, "Twist angle", Some("deg"))
                .value
                .starts_with("3.16")
        );
    }

    #[test]
    fn shaft_torsion_status_and_errors() {
        let caution = evaluate(&CalcRequest::ShaftTorsion {
            torque_nm: 4.0,
            diameter_mm: 10.0,
            length_mm: None,
            material: "PLA".to_owned(),
        })
        .unwrap();
        assert_eq!(caution.status, "caution");

        let fail = evaluate(&CalcRequest::ShaftTorsion {
            torque_nm: 10.0,
            diameter_mm: 10.0,
            length_mm: None,
            material: "PLA".to_owned(),
        })
        .unwrap();
        assert_eq!(fail.status, "fail");

        for (torque, diameter, length) in [
            (0.0, 12.0, None),
            (-5.0, 12.0, None),
            (45.0, 0.0, None),
            (45.0, f64::NAN, None),
            (45.0, 12.0, Some(0.0)),
            (45.0, 12.0, Some(f64::INFINITY)),
        ] {
            assert!(
                evaluate(&CalcRequest::ShaftTorsion {
                    torque_nm: torque,
                    diameter_mm: diameter,
                    length_mm: length,
                    material: "4140".to_owned(),
                })
                .is_err()
            );
        }
        assert!(
            evaluate(&CalcRequest::ShaftTorsion {
                torque_nm: 45.0,
                diameter_mm: 12.0,
                length_mm: None,
                material: "unknown alloy".to_owned(),
            })
            .is_err()
        );
    }

    #[test]
    fn material_lookup_supports_aliases_and_lists_properties() {
        for (input, expected) in [
            ("6061-T6", "6061-T6"),
            ("aluminum 6061-t6", "6061-T6"),
            ("7075", "7075-T6"),
            ("MILD STEEL", "1018"),
            ("4140 steel", "4140"),
            ("304 stainless", "304"),
            ("316 stainless", "316L"),
            ("bearing bronze", "C93200"),
            ("titanium", "Ti-6Al-4V"),
            ("pla", "PLA"),
            ("PETG", "PETG"),
            ("abs", "ABS"),
            ("nylon", "PA12"),
            ("delrin", "POM"),
        ] {
            let result = evaluate(&CalcRequest::MaterialLookup {
                material: input.to_owned(),
            })
            .unwrap();
            assert_eq!(result.kind, "material_lookup");
            assert_eq!(result.status, "info");
            assert_eq!(
                find_output(&result, "Canonical grade", None).value,
                expected
            );
            assert!(result.assumptions.contains(&MATERIAL_ASSUMPTION.to_owned()));
        }

        let aluminium = evaluate(&CalcRequest::MaterialLookup {
            material: "6061-T6".to_owned(),
        })
        .unwrap();
        assert_eq!(find_output(&aluminium, "Density", Some("g/cm³")).value, "2.70");
        assert_eq!(
            find_output(&aluminium, "Young's modulus (E)", Some("GPa")).value,
            "68.9"
        );
        assert_eq!(
            find_output(&aluminium, "Shear modulus (G)", Some("GPa")).value,
            "26.0"
        );
        assert_eq!(
            find_output(&aluminium, "Poisson's ratio (ν)", None).value,
            "0.330"
        );
        assert_eq!(
            find_output(&aluminium, "Yield strength", Some("MPa")).value,
            "276"
        );
        assert_eq!(
            find_output(&aluminium, "Ultimate tensile strength", Some("MPa")).value,
            "310"
        );
        assert!(evaluate(&CalcRequest::MaterialLookup {
            material: "".to_owned(),
        })
        .is_err());
        assert!(evaluate(&CalcRequest::MaterialLookup {
            material: "unobtainium".to_owned(),
        })
        .is_err());
    }

    #[test]
    fn extract_calc_request_parses_fenced_and_bare_blocks() {
        let fenced = "Here is the calculation.\n```json\n{\"calc\":{\"kind\":\"material_lookup\",\"material\":\"6061-T6\"}}\n```";
        assert_eq!(
            extract_calc_request(fenced),
            Some(CalcRequest::MaterialLookup {
                material: "6061-T6".to_owned(),
            })
        );
        let bare = "Result: {\"calc\":{\"kind\":\"bolt_clearance\",\"metric_size\":\"M6\"}}";
        assert_eq!(
            extract_calc_request(bare),
            Some(CalcRequest::BoltClearance {
                metric_size: "M6".to_owned(),
                fit: "medium".to_owned(),
            })
        );
        let fit = "```\n{\"calc\":{\"kind\":\"iso_fit\",\"nominal_mm\":20,\"hole_class\":\"H7\",\"shaft_class\":\"g6\"}}\n```";
        assert_eq!(
            extract_calc_request(fit),
            Some(CalcRequest::IsoFit {
                nominal_mm: 20.0,
                hole_class: "H7".to_owned(),
                shaft_class: "g6".to_owned(),
            })
        );
    }

    #[test]
    fn extract_calc_request_rejects_mixed_design_blocks_and_bad_shapes() {
        let mixed_script = "```json\n{\"calc\":{\"kind\":\"material_lookup\",\"material\":\"6061-T6\"},\"script\":{}}\n```";
        assert_eq!(extract_calc_request(mixed_script), None);
        let mixed_template = "```json\n{\"template\":\"l_bracket\",\"calc\":{\"kind\":\"material_lookup\",\"material\":\"6061-T6\"}}\n```";
        assert_eq!(extract_calc_request(mixed_template), None);
        let mixed_assembly = "```json\n{\"calc\":{\"kind\":\"material_lookup\",\"material\":\"6061-T6\"},\"assembly_plan\":{}}\n```";
        assert_eq!(extract_calc_request(mixed_assembly), None);
        assert_eq!(
            extract_calc_request("```json\n{\"calc\":{\"kind\":\"nope\"}}\n```"),
            None
        );
        assert_eq!(
            extract_calc_request("```json\n{\"calc\":\"not an object\"}\n```"),
            None
        );
        assert_eq!(extract_calc_request("no json here"), None);
    }

    #[test]
    fn unclosed_fence_ending_in_multibyte_utf8_never_panics() {
        let fenced = "Temperature 25 °C — 10×20\n```json\n{\"calc\":{\"kind\":\"material_lookup\",\"material\":\"6061-T6\"}}\nEnds 25 °C — 10×20";
        assert_eq!(
            extract_calc_request(fenced),
            Some(CalcRequest::MaterialLookup {
                material: "6061-T6".to_owned(),
            })
        );
        assert_eq!(
            strip_calc_json_block(fenced),
            "Temperature 25 °C — 10×20"
        );

        let no_objects = "prefix\n```text\n25 °C — 10×20";
        assert_eq!(extract_calc_request(no_objects), None);
        assert_eq!(strip_calc_json_block(no_objects), "prefix\n```text\n25 °C — 10×20");
    }

    #[test]
    fn strip_calc_json_block_keeps_prose() {
        let fenced = "Result below.\n```json\n{\"calc\":{\"kind\":\"material_lookup\",\"material\":\"6061-T6\"}}\n```";
        assert_eq!(strip_calc_json_block(fenced), "Result below.");
        let bare = "The answer is 6.6 mm. {\"calc\":{\"kind\":\"bolt_clearance\",\"metric_size\":\"M6\"}}";
        assert_eq!(strip_calc_json_block(bare), "The answer is 6.6 mm.");
        let only_block = "```json\n{\"calc\":{\"kind\":\"material_lookup\",\"material\":\"6061-T6\"}}\n```";
        assert_eq!(strip_calc_json_block(only_block), "");
    }

    #[test]
    fn local_calc_parses_the_example_prompts() {
        let iso = try_local_calc("20 mm H7/g6").expect("iso fit");
        assert_eq!(iso.kind, "iso_fit");
        assert_eq!(find_output(&iso, "Fit type", None).value, "Clearance fit");

        let bolt = try_local_calc("M6 clearance").expect("bolt");
        assert_eq!(bolt.kind, "bolt_clearance");
        assert_eq!(
            find_output(&bolt, "Selected clearance hole", Some("mm")).value,
            "6.6"
        );

        let torsion =
            try_local_calc("12 mm 4140 shaft 45 Nm torque").expect("shaft torsion");
        assert_eq!(torsion.kind, "shaft_torsion");
        assert_eq!(torsion.status, "pass");
        assert!(
            find_output(&torsion, "Torsional shear stress", Some("MPa"))
                .value
                .starts_with("132.6")
        );

        let beam =
            try_local_calc("cantilever 200 N 60 mm 40x6 6061").expect("beam bending");
        assert_eq!(beam.kind, "beam_bending");
        assert_eq!(beam.status, "pass");
        assert_eq!(
            find_output(&beam, "Max bending moment", Some("N·mm")).value,
            "12000.000"
        );

        let material = try_local_calc("properties of 6061-T6").expect("material");
        assert_eq!(material.kind, "material_lookup");
        assert_eq!(
            find_output(&material, "Canonical grade", None).value,
            "6061-T6"
        );
    }

    #[test]
    fn local_calc_handles_variations_and_rejects_unclear_prompts() {
        let beam_request =
            parse_beam_prompt("simply supported 500 N 1.2 m 20 x 8 mm 4140 steel").expect("beam");
        match beam_request {
            CalcRequest::BeamBending {
                support,
                load_n,
                length_mm,
                width_mm,
                thickness_mm,
                material,
            } => {
                assert_eq!(support, "simply_supported");
                assert_eq!(load_n, 500.0);
                assert_eq!(length_mm, 1200.0);
                assert_eq!(width_mm, 20.0);
                assert_eq!(thickness_mm, 8.0);
                assert_eq!(material, "4140");
            }
            other => panic!("unexpected request: {other:?}"),
        }
        let supported =
            try_local_calc("simply supported 500 N 1.2 m 20 x 8 mm 4140 steel").expect("beam");
        assert_eq!(supported.kind, "beam_bending");
        assert_eq!(
            supported
                .inputs
                .iter()
                .find(|input| input.label == "Length")
                .map(|input| input.value.as_str()),
            Some("1200")
        );

        // A generic material keyword without a recognized grade is ambiguous.
        assert_eq!(
            try_local_calc("simply supported 500 N 1.2 m 20 x 8 mm steel"),
            None
        );
        assert_eq!(
            try_local_calc("cantilever 200 N 60 mm 40x6 aluminum"),
            None
        );
        // Section numbers can never stand in for a missing beam length.
        assert_eq!(try_local_calc("cantilever 200 N 40x6 mm 6061"), None);
        assert_eq!(try_local_calc("cantilever 200 N 40 x 6 6061"), None);

        // The matched length span is removed before reading the shaft diameter.
        match parse_torsion_prompt("200 mm long 12 mm shaft 45 Nm") {
            Some(CalcRequest::ShaftTorsion {
                torque_nm,
                diameter_mm,
                length_mm,
                ..
            }) => {
                assert_eq!(torque_nm, 45.0);
                assert_eq!(diameter_mm, 12.0);
                assert_eq!(length_mm, Some(200.0));
            }
            other => panic!("unexpected torsion request: {other:?}"),
        }
        match parse_torsion_prompt("L=200 mm 12 mm 4140 shaft 45 Nm") {
            Some(CalcRequest::ShaftTorsion {
                diameter_mm,
                length_mm,
                ..
            }) => {
                assert_eq!(diameter_mm, 12.0);
                assert_eq!(length_mm, Some(200.0));
            }
            other => panic!("unexpected torsion request: {other:?}"),
        }

        // ISO 286 is the standard number, never a nominal diameter.
        assert_eq!(parse_iso_prompt("ISO 286 H7/g6"), None);
        assert_eq!(parse_iso_prompt("ISO286 H7/g6"), None);
        assert_eq!(
            parse_iso_prompt("ISO286-2 H7/g6 20 mm"),
            Some(CalcRequest::IsoFit {
                nominal_mm: 20.0,
                hole_class: "H7".to_owned(),
                shaft_class: "g6".to_owned(),
            })
        );

        let bolt = try_local_calc("M8 fine clearance hole").expect("bolt fine");
        assert_eq!(
            find_output(&bolt, "Selected clearance hole", Some("mm")).value,
            "8.4"
        );
        let torsion = try_local_calc("45 Nm torque on 12 mm 4140 shaft").expect("torsion");
        assert_eq!(torsion.kind, "shaft_torsion");
        let torsion_length =
            try_local_calc("12 mm 4140 shaft 45 Nm torque 200 mm long").expect("torsion len");
        assert!(
            torsion_length
                .outputs
                .iter()
                .any(|output| output.label == "Twist angle")
        );
        let material = try_local_calc("material properties of 316 stainless").expect("material");
        assert_eq!(
            find_output(&material, "Canonical grade", None).value,
            "316L"
        );

        assert_eq!(try_local_calc("hello there"), None);
        assert_eq!(try_local_calc("make me an L bracket 40 mm wide"), None);
        assert_eq!(try_local_calc("M7 clearance"), None);
        assert_eq!(try_local_calc("20 mm H7/Z9"), None);
        assert_eq!(try_local_calc("properties of unobtainium"), None);
        assert_eq!(try_local_calc("cantilever 0 N 60 mm 40x6 6061"), None);
    }

    #[test]
    fn cots_lookup_wire_contract_and_nema_dimensions() {
        let request: CalcRequest =
            serde_json::from_str(r#"{"kind":"cots_lookup","part":"NEMA 17"}"#).unwrap();
        assert_eq!(
            request,
            CalcRequest::CotsLookup {
                part: "NEMA 17".to_owned(),
            }
        );
        assert!(CALC_INSTRUCTION.contains(r#"{"calc":{"kind":"cots_lookup","part":"NEMA 17"}}"#));

        let nema14 = evaluate(&CalcRequest::CotsLookup {
            part: "nema-14".to_owned(),
        })
        .unwrap();
        assert_eq!(nema14.kind, "cots_lookup");
        assert_eq!(nema14.status, "info");
        assert_eq!(find_output(&nema14, "Faceplate", Some("mm")).value, "35.3 × 35.3");
        assert_eq!(
            find_output(&nema14, "Bolt spacing", Some("mm")).value,
            "26.0 × 26.0"
        );
        assert_eq!(find_output(&nema14, "Mounting", None).value, "4× M3");
        assert_eq!(
            find_output(&nema14, "Pilot boss", Some("mm")).value,
            "Ø22.0 × 2.0"
        );
        assert_eq!(find_output(&nema14, "Shaft diameter", Some("mm")).value, "Ø5.0");

        let nema17 = evaluate(&CalcRequest::CotsLookup {
            part: "nema17".to_owned(),
        })
        .unwrap();
        assert_eq!(find_output(&nema17, "Faceplate", Some("mm")).value, "42.3 × 42.3");
        assert_eq!(
            find_output(&nema17, "Bolt spacing", Some("mm")).value,
            "31.0 × 31.0"
        );
        assert_eq!(find_output(&nema17, "Mounting", None).value, "4× M3");
        assert_eq!(
            find_output(&nema17, "Pilot boss", Some("mm")).value,
            "Ø22.0 × 2.0"
        );
        assert_eq!(find_output(&nema17, "Shaft diameter", Some("mm")).value, "Ø5.0");

        let nema23 = evaluate(&CalcRequest::CotsLookup {
            part: "NEMA 23".to_owned(),
        })
        .unwrap();
        assert_eq!(find_output(&nema23, "Faceplate", Some("mm")).value, "57.2 × 57.2");
        assert_eq!(
            find_output(&nema23, "Bolt spacing", Some("mm")).value,
            "47.14 × 47.14"
        );
        assert_eq!(find_output(&nema23, "Mounting", None).value, "4× M5");
        assert_eq!(
            find_output(&nema23, "Mounting clearance", Some("mm")).value,
            "5.0 / 5.2"
        );
        assert_eq!(
            find_output(&nema23, "Pilot boss", Some("mm")).value,
            "Ø38.1 × 1.6"
        );
        assert!(
            find_output(&nema23, "Shaft diameter", Some("mm"))
                .value
                .contains("Ø6.35")
        );

        let nema34 = evaluate(&CalcRequest::CotsLookup {
            part: "NEMA-34".to_owned(),
        })
        .unwrap();
        assert_eq!(find_output(&nema34, "Faceplate", Some("mm")).value, "86.0 × 86.0");
        assert_eq!(
            find_output(&nema34, "Bolt spacing", Some("mm")).value,
            "69.6 × 69.6"
        );
        assert_eq!(find_output(&nema34, "Mounting", None).value, "4× M6");
        assert_eq!(
            find_output(&nema34, "Mounting clearance", Some("mm")).value,
            "6.6"
        );
        assert_eq!(
            find_output(&nema34, "Pilot boss", Some("mm")).value,
            "Ø73.0 × 2.0"
        );
        assert_eq!(
            find_output(&nema34, "Shaft diameter", Some("mm")).value,
            "Ø14.0"
        );
    }

    #[test]
    fn cots_lookup_covers_bearings_extrusions_and_linear_rails() {
        for (code, bore, outside, width, radius) in [
            ("608", "8", "22", "7", "0.3"),
            ("6000", "10", "26", "8", "0.3"),
            ("6001", "12", "28", "8", "0.3"),
            ("6002", "15", "32", "9", "0.3"),
            ("6004", "20", "42", "12", "0.6"),
            ("6200", "10", "30", "9", "0.6"),
            ("6201", "12", "32", "10", "0.6"),
            ("6202", "15", "35", "11", "0.6"),
            ("6203", "17", "40", "12", "0.6"),
            ("6204", "20", "47", "14", "1.0"),
            ("6205", "25", "52", "15", "1.0"),
            ("6304", "20", "52", "15", "1.1"),
            ("6305", "25", "62", "17", "1.1"),
        ] {
            for alias in [code.to_owned(), format!("{code}zz"), format!("{code}-2rs")] {
                let result = evaluate(&CalcRequest::CotsLookup { part: alias.clone() })
                    .unwrap_or_else(|error| panic!("{alias}: {error}"));
                assert_eq!(result.kind, "cots_lookup");
                assert_eq!(find_output(&result, "Bore diameter (d)", Some("mm")).value, bore);
                assert_eq!(
                    find_output(&result, "Outside diameter (D)", Some("mm")).value,
                    outside
                );
                assert_eq!(find_output(&result, "Width (B)", Some("mm")).value, width);
                assert_eq!(
                    find_output(&result, "Chamfer radius (r)", Some("mm")).value,
                    radius
                );
            }
        }
        assert_eq!(
            evaluate(&CalcRequest::CotsLookup {
                part: "6204zz".to_owned(),
            })
            .unwrap()
            .title,
            "COTS standard — 6204 deep groove ball bearing"
        );

        for (part, section, slot, bore, pitch) in [
            ("2020", "20 × 20", "6", Some("M5"), None),
            ("2020 extrusion", "20 × 20", "6", Some("M5"), None),
            ("2040", "20 × 40", "6", None, Some("20")),
            ("3030", "30 × 30", "8", Some("M8"), None),
            ("4040", "40 × 40", "8", Some("M8/M10"), None),
            ("4040 aluminum", "40 × 40", "8", Some("M8/M10"), None),
            ("4080", "40 × 80", "8", None, Some("40")),
        ] {
            let result = evaluate(&CalcRequest::CotsLookup {
                part: part.to_owned(),
            })
            .unwrap_or_else(|error| panic!("{part}: {error}"));
            assert_eq!(find_output(&result, "Cross-section", Some("mm")).value, section);
            assert_eq!(find_output(&result, "Slot width", Some("mm")).value, slot);
            if let Some(bore) = bore {
                assert_eq!(find_output(&result, "Center bore", None).value, bore);
            }
            if let Some(pitch) = pitch {
                assert_eq!(find_output(&result, "Hole pitch", Some("mm")).value, pitch);
            }
        }

        for (part, dimensions, pattern, screw) in [
            ("MGN9H", "20 × 39.9 × 10", "15 × 16", "M3"),
            ("mgn12h", "27 × 45.4 × 13", "20 × 20", "M3"),
            ("MGN12C", "27 × 34.7 × 13", "20 × 15", "M3"),
            ("MGN15H", "32 × 58.8 × 16", "25 × 25", "M3"),
            ("HGH20CA", "44 × 77.5 × 30", "32 × 36", "M5"),
        ] {
            let result = evaluate(&CalcRequest::CotsLookup {
                part: part.to_owned(),
            })
            .unwrap_or_else(|error| panic!("{part}: {error}"));
            assert_eq!(
                find_output(&result, "Carriage dimensions", Some("mm")).value,
                dimensions
            );
            assert_eq!(
                find_output(&result, "Mounting pattern", Some("mm")).value,
                pattern
            );
            assert_eq!(find_output(&result, "Mounting screw", None).value, screw);
        }

        assert!(evaluate(&CalcRequest::CotsLookup {
            part: "not-a-part".to_owned(),
        })
        .is_err());
        assert!(evaluate(&CalcRequest::CotsLookup {
            part: "  ".to_owned(),
        })
        .is_err());
    }

    #[test]
    fn local_calc_parses_cots_prompts_and_aliases() {
        for (prompt, expected) in [
            ("NEMA 17 dimensions", "COTS standard — NEMA 17 stepper motor"),
            ("nema-17 mounting pattern", "COTS standard — NEMA 17 stepper motor"),
            ("6204 bearing", "COTS standard — 6204 deep groove ball bearing"),
            ("608zz", "COTS standard — 608 deep groove ball bearing"),
            ("6204-2rs bearing specs", "COTS standard — 6204 deep groove ball bearing"),
            ("2020 extrusion", "COTS standard — 2020 T-slot extrusion"),
            ("4040 aluminum profile", "COTS standard — 4040 T-slot extrusion"),
            ("mgn12h", "COTS standard — MGN12H linear rail carriage"),
        ] {
            let result = try_local_calc(prompt).unwrap_or_else(|| panic!("no calc for {prompt}"));
            assert_eq!(result.kind, "cots_lookup", "{prompt}");
            assert_eq!(result.title, expected, "{prompt}");
        }
        assert_eq!(try_local_calc("what is the weather"), None);
        for non_lookup in [
            "design a bracket for a NEMA 17 motor",
            "mount plate for MGN12H rail",
            "608 rpm",
            "6000 N",
            "design a 2020 mm aluminum plate with a slot",
            "2020 mm bar",
        ] {
            assert_eq!(
                try_local_calc(non_lookup),
                None,
                "must not hijack non-lookup CAD/unit prompt: {non_lookup}"
            );
        }
    }
}
