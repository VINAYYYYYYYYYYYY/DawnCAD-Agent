"""Load the Dawn CAD design box.

FreeCAD runs this file with exec(), so the dock lives in the imported module.
FreeCAD already put this folder on ``sys.path``; the adapter paths are
prepared by ``Init.py`` (which every session runs) and are prepared again
here, because the graphical add-on may be loaded on its own.
"""

try:
    import dawn_cad_paths
except Exception:  # pragma: no cover - the add-on folder is incomplete
    dawn_cad_paths = None

if dawn_cad_paths is not None:
    try:
        dawn_cad_paths.prepare()
    except Exception:  # pragma: no cover - never block the workbench
        pass

import dawn_cad_gui

dawn_cad_gui.register()
