"""Exercise the fixed macro in a real, headless FreeCAD GUI process."""

import json
import os
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
MACRO = ROOT / "adapters/freecad/src/dawn_cad_agent_freecad/dawn_live.FCMacro"


@pytest.mark.skipif(not Path("/usr/bin/freecad").exists(), reason="FreeCAD is not installed")
def test_live_gui_builds_two_bodies(tmp_path: Path) -> None:
    script = {
        "summary": "Two plates",
        "components": [
            {
                "name": name,
                "steps": [
                    {
                        "op": "sketch",
                        "profile": "rectangle",
                        "plane": "XY",
                        "width": 10,
                        "height": 10,
                    },
                    {"op": "extrude", "length": 5},
                ],
            }
            for name in ("base", "riser")
        ],
        "assembly": [
            {"op": "place", "component": "base", "x": 0, "y": 0, "z": 0},
            {"op": "place", "component": "riser", "x": 20, "y": 0, "z": 0},
        ],
    }
    source = tmp_path / "script.json"
    report = tmp_path / "report.json"
    source.write_text(json.dumps(script))
    sites = list((ROOT / ".venv/lib").glob("python*/site-packages"))
    env = {
        **os.environ,
        "QT_QPA_PLATFORM": "offscreen",
        "DAWN_CAD_FREECAD_SYS_PATH": os.pathsep.join(
            map(str, [ROOT / "src", ROOT / "adapters/freecad/src", *sites])
        ),
        "DAWN_CAD_LIVE_SCRIPT": str(source),
        "DAWN_CAD_LIVE_LABEL": "Smoke",
        "DAWN_CAD_LIVE_REPORT": str(report),
        "DAWN_CAD_LIVE_EXIT": "1",
    }
    env.pop("QT_QPA_PLATFORMTHEME", None)
    env.update(
        HOME=str(tmp_path),
        XDG_CONFIG_HOME=str(tmp_path / "config"),
        XDG_CACHE_HOME=str(tmp_path / "cache"),
    )
    result = subprocess.run(
        ["/usr/bin/freecad", str(MACRO)], env=env, capture_output=True, text=True, timeout=120
    )
    assert report.exists(), result.stdout + result.stderr
    data = json.loads(report.read_text())
    assert data["error"] is None, data["error"]
    assert result.returncode == 0, result.stderr
    assert data["body_labels"] == ["base", "riser"]
    assert data["solid_count"] == 2
