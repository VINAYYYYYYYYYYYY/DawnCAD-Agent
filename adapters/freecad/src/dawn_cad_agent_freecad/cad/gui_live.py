"""Build a stored construction script in an already running FreeCAD GUI."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

from dawn_cad_agent.contracts import load_construction
from dawn_cad_agent_freecad.cad.compile import compile_construction
from dawn_cad_agent_freecad.cad.design import DesignRequest, run_open
from dawn_cad_agent_freecad.cad.procedure import parse_calls
from dawn_cad_agent_freecad.cad.runtime import FreeCADModules, load_gui_modules


def build_live(path: Path, label: str) -> None:
    """Build one script without closing or saving the user's document."""
    FreeCAD, FreeCADGui, ObjectsFem, Part = load_gui_modules()

    script = load_construction(json.loads(path.read_text(encoding="utf-8")))
    request = DesignRequest(
        calls=parse_calls(compile_construction(script)),
        export_formats=(),
        document_name=label,
        artifact_stem="dawn",
    )
    modules = FreeCADModules(
        freecad=FreeCAD,
        part=Part,
        objects_fem=ObjectsFem,
        ccx_tools=None,
        version="",
        import_root="",
        import_order=(),
        solver_bridge_detail="",
    )

    def show_step(_tool: str, _sketch: str) -> None:
        if os.environ.get("QT_QPA_PLATFORM") != "offscreen":
            FreeCADGui.updateGui()
            time.sleep(0.15)

    run_open(request, modules, on_step=show_step, automatic_redesign=False)
    FreeCAD.ActiveDocument.recompute()
    if os.environ.get("QT_QPA_PLATFORM") != "offscreen":
        FreeCADGui.activeDocument().activeView().viewAxonometric()
        FreeCADGui.runCommand("Std_ViewFitAll")
        FreeCADGui.updateGui()
