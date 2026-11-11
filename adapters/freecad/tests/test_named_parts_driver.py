"""Exercise named assembly exports through the same FreeCADCmd driver as the provider."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
DRIVER = ROOT / "backend/crates/dawn-cad-providers/src/driver.py"


@pytest.mark.freecad
@pytest.mark.parametrize("fuse", [False, True])
def test_driver_exports_named_bodies_and_step_parts(tmp_path: Path, fuse: bool) -> None:
    executable = shutil.which("FreeCADCmd")
    if executable is None:
        pytest.skip("FreeCADCmd is not installed")
    components = [
        {
            "name": name,
            "steps": [
                {"op": "sketch", "profile": "rectangle", "width": 10, "height": 10},
                {"op": "extrude", "length": 5},
            ],
        }
        for name in ("base", "column", "screw")
    ]
    assembly = [
        {"op": "place", "component": name, "x": x, "y": 0, "z": 0}
        for name, x in (("base", 0), ("column", 10), ("screw", 30))
    ]
    if fuse:
        assembly.append({"op": "fuse", "components": ["base", "column"]})
    request = tmp_path / "request.json"
    output = tmp_path / "output.json"
    request.write_text(
        json.dumps(
            {"script": {"summary": "Three parts", "components": components, "assembly": assembly}}
        )
    )
    site_packages = list((ROOT / ".venv/lib").glob("python*/site-packages"))
    env = os.environ.copy()
    env.update(
        {
            "DAWN_CAD_FREECAD_SYS_PATH": os.pathsep.join(
                map(str, [ROOT / "src", ROOT / "adapters/freecad/src", *site_packages])
            ),
            "DAWN_CAD_FREECAD_WORKSPACE": str(tmp_path),
            "DAWN_CAD_FREECAD_REQUEST": str(request),
            "DAWN_CAD_FREECAD_OUTPUT": str(output),
            "DAWN_CAD_FREECAD_MAX_ARTIFACT_BYTES": "50000000",
        }
    )
    subprocess.run([executable, str(DRIVER)], env=env, check=True, capture_output=True, timeout=120)
    result = json.loads(output.read_text())
    assert result["ok"], result
    inspect = tmp_path / "inspect_export.py"
    inspected = tmp_path / "inspect.json"
    inspect.write_text(
        """import FreeCAD as App, Import, json, os\ndoc = App.openDocument(os.environ["FCSTD"])\nbodies = [(o.Label, o.Placement.Base.x, o.Visibility) for o in doc.Objects if o.TypeId == "PartDesign::Body"]\nfeatures = [(o.Label, o.Visibility) for o in doc.Objects if o.TypeId == "Part::Feature"]\nApp.closeDocument(doc.Name)\ndoc = App.newDocument("Imported")\nImport.insert(os.environ["STEP"], doc.Name)\ndoc.recompute()\nsolids = [(o.Label, o.Shape.BoundBox.XMin) for o in doc.Objects if getattr(getattr(o, "Shape", None), "ShapeType", "") == "Solid"]\nwith open(os.environ["INSPECTED"], "w") as out: json.dump({"bodies": bodies, "features": features, "solids": solids}, out)\n"""
    )
    env.update(
        {
            "FCSTD": str(tmp_path / "artifacts/dawn-cad-provider.fcstd"),
            "STEP": str(tmp_path / "artifacts/dawn-cad-provider.step"),
            "INSPECTED": str(inspected),
        }
    )
    subprocess.run(
        [executable, str(inspect)], env=env, check=True, capture_output=True, timeout=120
    )
    data = json.loads(inspected.read_text())
    assert data["bodies"] == [["base", 0.0, True], ["column", 10.0, True], ["screw", 30.0, True]]
    # A fused pair is one solid named after its members, never two
    # overlapping copies; unfused parts stay separate named solids.
    expected = [["base + column", 0.0], ["screw", 30.0]] if fuse else [["base", 0.0], ["column", 10.0], ["screw", 30.0]]
    assert sorted(data["solids"]) == expected
    assert any(label == "base + column" for label, _ in data["features"]) == fuse
    assert all(not visible for label, visible in data["features"] if label == "Assembly")
    assert result["measurement"]["volume_mm3"] == pytest.approx(1500)
    assert result["measurement"]["area_mm2"] == pytest.approx(1100 if fuse else 1200)
    assert result["solid_count"] == (2 if fuse else 3)
    assert result["warnings"] == []
    assert result["ineffective_cuts"] == 0
