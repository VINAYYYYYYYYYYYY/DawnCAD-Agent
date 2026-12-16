# Engineering Safety Disclaimer

**Read this disclaimer before using Dawn CAD Agent or Dawn CAD Studio to design, export, or manufacture physical parts.**

## 1. Provided "As Is" — No Warranty

Dawn CAD Agent and Dawn CAD Studio (collectively, **"Dawn CAD"**) are open-source, AI-assisted mechanical design aids licensed under `MIT OR Apache-2.0`. As stated in [`LICENSE-MIT`](LICENSE-MIT) and [`LICENSE-APACHE`](LICENSE-APACHE), the software is provided **"AS IS"**, without warranty of any kind, express or implied, including without limitation any warranties of merchantability, fitness for a particular purpose, accuracy, manufacturability, or non-infringement.

## 2. Not an Engineering Analysis or Certification Tool

Dawn CAD captures design intent in chat, compiles parametric construction scripts via local CAD kernels, measures nominal geometry, and exports neutral CAD files (STEP, STL, SVG, FCStd). It is **not** an engineering analysis, simulation, or certification tool:

- **No structural, thermal, fluid, or safety analysis.** Dawn CAD runs no FEA, CFD, fatigue, buckling, impact, or thermal solver and never reports stresses, displacements, or safety factors.
- **"Verified" means geometric validity only.** A `"verified": true` badge means only that the CAD kernel reported a valid B-Rep solid matching the expected solid count and bounding envelope. It is **not** a strength, fit, assembly-clearance, manufacturability, or regulatory-compliance verdict.
- **No material database or GD&T stack-up.** Declared material labels and tolerance callouts (e.g., `"6061-T6"`, `"Ø10 H7"`) are recorded as user-stated metadata only; Dawn CAD does not perform tolerance stack-ups, fit-class calculations, or material strength lookups.
- **AI-generated geometry can contain silent errors.** Large language models can misinterpret design requirements, omit clearances, invert features, or produce physically unmanufacturable or structurally inadequate parts.

## 3. Prohibited Unverified Use in Safety-Critical Applications

Do **not** rely on unverified Dawn CAD outputs for:

- Load-bearing structural components or lifting/rigging hardware;
- Medical, dental, surgical, or life-support devices;
- Aerospace, aviation, drone, or spaceflight hardware;
- Automotive, railway, marine, or other transportation safety systems;
- Pressure vessels, boilers, piping, valves, or hazardous-material containment;
- Electrical enclosures, robotics, or industrial machinery where failure could cause personal injury, death, or significant property damage.

## 4. User Responsibility for Independent Verification

You are solely responsible for independently reviewing, measuring, simulating, prototyping, and verifying every dimension, tolerance, clearance, thread, material specification, manufacturing process, and safety margin with qualified engineering judgment and appropriate certified tools before machining, 3D printing, molding, assembling, or placing any part into service.

For technical detail on every measurement boundary and known limitation, see [`docs/studio-limitations.md`](docs/studio-limitations.md).
