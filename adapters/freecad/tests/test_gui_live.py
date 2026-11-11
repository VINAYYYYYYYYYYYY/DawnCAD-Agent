"""The GUI runner uses the shared compiler without saving or closing documents."""

import json
import sys
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace

import pytest

from dawn_cad_agent_freecad.cad import gui_live
from dawn_cad_agent_freecad.cad.design import DesignRequest
from dawn_cad_agent_freecad.cad.runtime import FreeCADModules


def test_live_build_compiles_and_updates_gui(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    script = {
        "summary": "A pin",
        "components": [
            {
                "name": "pin",
                "steps": [
                    {"op": "sketch", "profile": "circle", "diameter": 10},
                    {"op": "extrude", "length": 20},
                ],
            }
        ],
    }
    path = tmp_path / "script.json"
    path.write_text(json.dumps(script))
    events = []
    document = SimpleNamespace(recompute=lambda: events.append("recompute"))
    gui = SimpleNamespace(
        updateGui=lambda: events.append("update"),
        activeDocument=lambda: SimpleNamespace(
            activeView=lambda: SimpleNamespace(viewAxonometric=lambda: events.append("axonometric"))
        ),
        runCommand=lambda command: events.append(command),
    )
    for name, module in {
        "FreeCAD": SimpleNamespace(ActiveDocument=document),
        "FreeCADGui": gui,
        "Part": object(),
        "ObjectsFem": object(),
    }.items():
        monkeypatch.setitem(sys.modules, name, module)
    monkeypatch.setattr(gui_live.time, "sleep", lambda _: None)

    def run(
        request: DesignRequest,
        modules: FreeCADModules,
        *,
        on_step: Callable[[str, str], None],
        automatic_redesign: bool,
    ) -> None:
        del modules
        assert request.document_name == "Pin"
        assert request.calls
        assert not automatic_redesign
        on_step("partdesign.body", "")

    monkeypatch.setattr(gui_live, "run_open", run)
    gui_live.build_live(path, "Pin")
    assert events == ["update", "recompute", "axonometric", "Std_ViewFitAll", "update"]
