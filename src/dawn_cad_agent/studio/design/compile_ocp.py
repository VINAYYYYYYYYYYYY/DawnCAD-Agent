"""Compile a Dawn CAD ConstructionScript into OpenCascade B-Rep geometry.

This is Studio's v1 construction compiler. It accepts the neutral script
language in :mod:`dawn_cad_agent.contracts.construction` and lowers the supported
subset to exact ``TopoDS_Shape`` solids through OCP. The semantics are pinned
by ``docs/construction-semantics.md``, not by intuition:

* ``XY`` maps ``(u, v)`` to ``(u, v, 0)`` with normal ``+Z``;
* ``XZ`` maps ``(u, v)`` to ``(u, 0, v)`` with normal ``-Y``;
* ``YZ`` maps ``(u, v)`` to ``(0, u, v)`` with normal ``+X``;
* an extrusion follows the normal, or the opposite direction when
  ``reversed`` is set;
* a pocket always cuts along the canonical normal, independent of whether the
  preceding extrusion was reversed.

Everything outside the subset is refused before any geometry is built, with a
:class:`~dawn_cad_agent.contracts.construction.ConstructionError` that names the
operation. The compiler never writes an artifact and never approximates an
unsupported feature.

The L-bracket shape used by the ADR is assembled from two components because
the bore runs along ``Y`` while the base plate is an ``XY`` pad. The upright is
an ``XZ`` pad with a through pocket; the whole upright is then placed at
``y = T`` and fused with the base. That is the v1-compatible construction.
"""

from __future__ import annotations

import math
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Final

from OCP.Bnd import Bnd_Box  # type: ignore[import-untyped]
from OCP.BRep import BRep_Builder, BRep_Tool  # type: ignore[import-untyped]
from OCP.BRepAlgoAPI import (  # type: ignore[import-untyped]
    BRepAlgoAPI_Common,
    BRepAlgoAPI_Cut,
    BRepAlgoAPI_Fuse,
)
from OCP.BRepBndLib import BRepBndLib  # type: ignore[import-untyped]
from OCP.BRepBuilderAPI import (  # type: ignore[import-untyped]
    BRepBuilderAPI_MakeEdge,
    BRepBuilderAPI_MakeFace,
    BRepBuilderAPI_MakePolygon,
    BRepBuilderAPI_MakeWire,
    BRepBuilderAPI_Transform,
    BRepBuilderAPI_TransitionMode,
)
from OCP.BRepCheck import BRepCheck_Analyzer  # type: ignore[import-untyped]
from OCP.BRepFilletAPI import (  # type: ignore[import-untyped]
    BRepFilletAPI_MakeChamfer,
    BRepFilletAPI_MakeFillet,
)
from OCP.BRepGProp import BRepGProp  # type: ignore[import-untyped]
from OCP.BRepLib import BRepLib  # type: ignore[import-untyped]
from OCP.BRepOffsetAPI import BRepOffsetAPI_MakePipeShell  # type: ignore[import-untyped]
from OCP.BRepPrimAPI import (  # type: ignore[import-untyped]
    BRepPrimAPI_MakePrism,
    BRepPrimAPI_MakeRevol,
)
from OCP.Geom import Geom_CylindricalSurface  # type: ignore[import-untyped]
from OCP.Geom2d import Geom2d_Line  # type: ignore[import-untyped]
from OCP.gp import (  # type: ignore[import-untyped]
    gp_Ax1,
    gp_Ax2,
    gp_Ax3,
    gp_Circ,
    gp_Dir,
    gp_Dir2d,
    gp_Pnt,
    gp_Pnt2d,
    gp_Trsf,
    gp_Vec,
)
from OCP.GProp import GProp_GProps  # type: ignore[import-untyped]
from OCP.collections import (  # type: ignore[import-untyped]
    IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher,
)
from OCP.TopAbs import TopAbs_EDGE, TopAbs_SOLID  # type: ignore[import-untyped]
from OCP.TopExp import TopExp, TopExp_Explorer  # type: ignore[import-untyped]
from OCP.TopoDS import (  # type: ignore[import-untyped]
    TopoDS,
    TopoDS_Compound,
    TopoDS_Shape,
)

from dawn_cad_agent.contracts.construction import (
    AnalysisScript,
    AssemblyStep,
    ComponentScript,
    ComponentStep,
    ConstructionError,
    ConstructionScript,
    EditStep,
)

#: The default wall-clock compile budget.
#:
#: A 500-step design (a 2 000 x 2 000 x 5 mm plate with 249 through holes)
#: compiles and measures in 16.9 s on this host, and the 202-step 100-hole
#: plate in 2.5 s. Sixty seconds covers the whole budget with margin while
#: still refusing a runaway compile.
DEFAULT_COMPILE_TIMEOUT_SECONDS: Final[float] = 60.0
SUPPORTED_COMPONENT_OPS: Final[frozenset[str]] = frozenset(
    {
        "sketch",
        "extrude",
        "revolve",
        "pocket",
        "helix",
        "coil",
        "fillet",
        "chamfer",
        "counterbore",
        "slot",
    }
)
SUPPORTED_ASSEMBLY_OPS: Final[frozenset[str]] = frozenset({"place", "fuse"})
UNSUPPORTED_PREFIX: Final[str] = "unsupported by the Studio OCP compiler v1: "
THROUGH_ALL_MARGIN_MM: Final[float] = 1.0
_ZERO_MM: Final[float] = 1e-9
_ZERO_VOLUME_MM3: Final[float] = 1e-9

_PLANE_NORMALS: Final[dict[str, tuple[float, float, float]]] = {
    "XY": (0.0, 0.0, 1.0),
    "XZ": (0.0, -1.0, 0.0),
    "YZ": (1.0, 0.0, 0.0),
}
_REVOLVE_AXIS: Final[gp_Ax1] = gp_Ax1(gp_Pnt(0.0, 0.0, 0.0), gp_Dir(0.0, 1.0, 0.0))
#: An XZ sketch turns about its own vertical axis: the component Z axis.
_UPRIGHT_AXIS: Final[gp_Ax1] = gp_Ax1(gp_Pnt(0.0, 0.0, 0.0), gp_Dir(0.0, 0.0, 1.0))


@dataclass(frozen=True, slots=True)
class CompiledComponent:
    """One component's local and placed B-Rep shape."""

    name: str
    local_shape: TopoDS_Shape
    placed_shape: TopoDS_Shape
    placement_mm: tuple[float, float, float]


@dataclass(frozen=True, slots=True)
class CompilationResult:
    """The components and the single placed-or-fused assembly shape."""

    components: tuple[CompiledComponent, ...]
    assembly_shape: TopoDS_Shape
    fused: bool
    warnings: tuple[str, ...] = ()

    @property
    def shape(self) -> TopoDS_Shape:
        """Return the assembly shape (the shape a caller measures or exports)."""
        return self.assembly_shape

    def component(self, name: str) -> CompiledComponent:
        """Return a compiled component by name."""
        for component in self.components:
            if component.name == name:
                return component
        raise KeyError(name)


def compile_script(
    script: ConstructionScript,
    *,
    analysis: AnalysisScript | None = None,
    edits: Sequence[EditStep] = (),
    fillets: Mapping[str, float] | None = None,
    timeout_seconds: float = DEFAULT_COMPILE_TIMEOUT_SECONDS,
) -> CompilationResult:
    """Compile ``script`` into B-Rep solids within a wall-clock budget.

    ``analysis``, ``edits``, and ``fillets`` exist so a caller can prove those
    features are refused rather than silently dropped. Any non-empty value
    raises :class:`ConstructionError` naming the first offending operation.
    """
    if not math.isfinite(timeout_seconds) or timeout_seconds < 0:
        raise ConstructionError("the compile budget must be a non-negative finite number")
    started = time.monotonic()
    _check_budget(started, timeout_seconds)
    _refuse_unsupported(script, analysis=analysis, edits=edits, fillets=fillets)

    placements = _placements(script.assembly)
    rotations = {
        step.component: (step.rx, step.ry, step.rz)
        for step in script.assembly
        if step.op == "place" and step.component is not None
    }
    compiled: list[CompiledComponent] = []
    warnings: list[str] = []
    try:
        for component in script.components:
            _check_budget(started, timeout_seconds)
            local_shape, component_warnings = _build_component(component, started, timeout_seconds)
            _require_publishable(local_shape, f"component {component.name!r}")
            placement = placements.get(component.name, (0.0, 0.0, 0.0))
            placed_shape = _translated(
                local_shape, placement, rotations.get(component.name, (0.0, 0.0, 0.0))
            )
            if placed_shape is not local_shape:
                _require_publishable(placed_shape, f"placed component {component.name!r}")
            compiled.append(
                CompiledComponent(
                    name=component.name,
                    local_shape=local_shape,
                    placed_shape=placed_shape,
                    placement_mm=placement,
                )
            )
            warnings.extend(component_warnings)

        _check_budget(started, timeout_seconds)
        assembly_shape, fused = _assemble(script, compiled)
        _require_publishable(assembly_shape, "assembly")
    except ConstructionError:
        raise
    except Exception as error:  # pragma: no cover - OCP raises bare exceptions
        raise ConstructionError(
            f"the geometry kernel could not complete the script: {type(error).__name__}"
        ) from None

    _check_budget(started, timeout_seconds)
    return CompilationResult(
        components=tuple(compiled),
        assembly_shape=assembly_shape,
        fused=fused,
        warnings=tuple(warnings),
    )


# --------------------------------------------------------------------- refusals


def _refuse_unsupported(
    script: ConstructionScript,
    *,
    analysis: AnalysisScript | None,
    edits: Sequence[EditStep],
    fillets: Mapping[str, float] | None,
) -> None:
    if analysis is not None and analysis.steps:
        raise ConstructionError(f"{UNSUPPORTED_PREFIX}{analysis.steps[0].op}")
    for edit in edits:
        raise ConstructionError(f"{UNSUPPORTED_PREFIX}{edit.op}")
    if fillets:
        raise ConstructionError(f"{UNSUPPORTED_PREFIX}fillet")
    for component in script.components:
        for step in component.steps:
            if step.op not in SUPPORTED_COMPONENT_OPS:
                raise ConstructionError(f"{UNSUPPORTED_PREFIX}{step.op}")
    for assembly_step in script.assembly:
        if assembly_step.op not in SUPPORTED_ASSEMBLY_OPS:
            raise ConstructionError(f"{UNSUPPORTED_PREFIX}{assembly_step.op}")


def _placements(assembly: Sequence[AssemblyStep]) -> dict[str, tuple[float, float, float]]:
    placements: dict[str, tuple[float, float, float]] = {}
    for step in assembly:
        if step.op != "place":
            continue
        if step.component is None:
            raise ConstructionError("a place operation must name a component")
        name = step.component
        if name in placements:
            raise ConstructionError(f"component {name!r} is placed more than once")
        placements[name] = (step.x, step.y, step.z)
    return placements


# --------------------------------------------------------------------- components


def _build_component(
    component: ComponentScript,
    started: float,
    timeout_seconds: float,
) -> tuple[TopoDS_Shape, tuple[str, ...]]:
    shape: TopoDS_Shape | None = None
    pending: ComponentStep | None = None
    last_solid_plane: str | None = None
    warnings: list[str] = []

    for index, step in enumerate(component.steps):
        _check_budget(started, timeout_seconds)
        if step.op == "sketch":
            pending = step
            continue
        if step.op in {"extrude", "revolve"}:
            if pending is None:
                raise ConstructionError(f"{step.op} in component {component.name!r} has no sketch")
            solid = _additive_solid(step, pending, component.name)
            if shape is None:
                shape = solid
            else:
                shape = _fuse(shape, solid, component.name)
            last_solid_plane = pending.plane
            pending = None
            continue
        if step.op == "helix":
            if pending is not None:
                raise ConstructionError(
                    f"helix in component {component.name!r} follows an unused sketch"
                )
            solid = _helix_solid(step, component.name)
            shape = solid if shape is None else _fuse(shape, solid, component.name)
            if last_solid_plane is None:
                last_solid_plane = "XY"
            continue
        if step.op == "coil":
            if pending is not None:
                raise ConstructionError(
                    f"coil in component {component.name!r} follows an unused sketch"
                )
            solid = _coil_solid(step, component.name)
            shape = solid if shape is None else _fuse(shape, solid, component.name)
            if last_solid_plane is None:
                last_solid_plane = "XY"
            continue
        if step.op == "pocket":
            if pending is None or shape is None:
                raise ConstructionError(
                    f"pocket in component {component.name!r} has no preceding solid and sketch"
                )
            cross = pending.plane != last_solid_plane
            if cross and step.length is not None:
                raise ConstructionError(
                    f"{UNSUPPORTED_PREFIX}a cross hole (pocket on {pending.plane} over a "
                    f"{last_solid_plane or 'missing'} solid) with a length; "
                    "a cross hole always cuts straight through"
                )
            if cross:
                shape, removed = _cross_cut(shape, pending, component.name)
            else:
                shape, removed = _cut(shape, pending, step, component.name)
            if not removed:
                warnings.append(
                    f"component {component.name!r}: pocket at step index {index} on "
                    f"{pending.plane} removed no material"
                )
            pending = None
            continue
        if step.op == "fillet":
            if pending is not None:
                raise ConstructionError(
                    f"fillet in component {component.name!r} follows an unused sketch"
                )
            if shape is None:
                raise ConstructionError(
                    f"fillet in component {component.name!r} has no preceding solid"
                )
            if step.length is None:
                raise ConstructionError(
                    f"fillet in component {component.name!r} requires a length"
                )
            shape = fillet_all_edges(shape, step.length, component.name)
            continue
        if step.op == "chamfer":
            if pending is not None:
                raise ConstructionError(
                    f"chamfer in component {component.name!r} follows an unused sketch"
                )
            if shape is None:
                raise ConstructionError(
                    f"chamfer in component {component.name!r} has no preceding solid"
                )
            if step.length is None:
                raise ConstructionError(
                    f"chamfer in component {component.name!r} requires a length"
                )
            shape = _chamfer_all_edges(shape, step.length, component.name)
            continue
        if step.op == "counterbore":
            if pending is not None:
                raise ConstructionError(
                    f"counterbore in component {component.name!r} follows an unused sketch"
                )
            if shape is None:
                raise ConstructionError(
                    f"counterbore in component {component.name!r} has no preceding solid"
                )
            shape, removed = _counterbore_cut(shape, step, component.name)
            if not removed:
                warnings.append(
                    f"component {component.name!r}: counterbore at step index {index} on "
                    f"{step.plane} removed no material"
                )
            continue
        if step.op == "slot":
            if pending is not None:
                raise ConstructionError(
                    f"slot in component {component.name!r} follows an unused sketch"
                )
            if shape is None:
                raise ConstructionError(
                    f"slot in component {component.name!r} has no preceding solid"
                )
            shape, removed = _slot_cut(shape, step, component.name)
            if not removed:
                warnings.append(
                    f"component {component.name!r}: slot at step index {index} on "
                    f"{step.plane} removed no material"
                )
            continue
        raise ConstructionError(f"{UNSUPPORTED_PREFIX}{step.op}")

    if shape is None:
        raise ConstructionError(f"component {component.name!r} produced no solid")
    if pending is not None:
        raise ConstructionError(f"component {component.name!r} ends with an unused sketch")
    return shape, tuple(warnings)


def _additive_solid(
    step: ComponentStep,
    sketch: ComponentStep,
    component_name: str,
) -> TopoDS_Shape:
    if sketch.profile == "circle" and step.op == "revolve":
        # The measured FreeCAD lowering: a circle revolve is an extrusion whose
        # length is the supplied length or the circle diameter.
        length = step.length if step.length is not None else sketch.diameter
        if length is None:
            raise ConstructionError(
                f"component {component_name!r} has a circle revolve without a size"
            )
        face = _profile_face(sketch)
        return _prism(face, _plane_normal(sketch.plane), length)

    face = _profile_face(sketch)
    if step.op == "extrude":
        if step.length is None:
            raise ConstructionError(f"component {component_name!r} extrudes without a length")
        direction = _plane_normal(sketch.plane)
        if step.reversed:
            direction = _negated(direction)
        return _prism(face, direction, step.length)

    angle = 360.0 if step.angle is None else step.angle
    axis = _REVOLVE_AXIS
    if sketch.plane == "XZ":
        low, high = _profile_u_range(sketch)
        if low < -_ZERO_MM and high > _ZERO_MM:
            raise ConstructionError(
                f"{UNSUPPORTED_PREFIX}revolve on XZ of a profile that crosses the Z axis "
                f"(its x runs from {_rust_float(low)} to {_rust_float(high)}; "
                "keep x >= 0, x is the radius)"
            )
        axis = _UPRIGHT_AXIS
    builder = BRepPrimAPI_MakeRevol(face, axis, math.radians(angle), True)
    if not builder.IsDone():
        raise ConstructionError(
            f"the geometry kernel could not revolve component {component_name!r}"
        )
    shape: TopoDS_Shape = builder.Shape()
    return shape


def _build_helix_spine(radius: float, z0: float, pitch: float, height: float) -> TopoDS_Shape:
    turns = height / pitch
    if not math.isfinite(turns) or turns <= 0.0:
        raise ConstructionError("invalid helix turns")
    axis = gp_Ax3(gp_Pnt(0.0, 0.0, z0), gp_Dir(0.0, 0.0, 1.0), gp_Dir(1.0, 0.0, 0.0))
    cylinder = Geom_CylindricalSurface(axis, radius)
    du = 2.0 * math.pi * turns
    dv = height
    line2d = Geom2d_Line(gp_Pnt2d(0.0, 0.0), gp_Dir2d(du, dv))
    edge_builder = BRepBuilderAPI_MakeEdge(line2d, cylinder, 0.0, math.hypot(du, dv))
    if not edge_builder.IsDone():
        raise ConstructionError("the geometry kernel could not build the helix spine")
    edge = edge_builder.Edge()
    BRepLib.BuildCurve3d_s(edge)
    wire_builder = BRepBuilderAPI_MakeWire(edge)
    if not wire_builder.IsDone():
        raise ConstructionError("the geometry kernel could not build the helix spine wire")
    wire: TopoDS_Shape = wire_builder.Wire()
    return wire


def _sweep_helix(spine: TopoDS_Shape, profile: TopoDS_Shape, label: str) -> TopoDS_Shape:
    pipe = BRepOffsetAPI_MakePipeShell(TopoDS.Wire(spine))
    pipe.SetMode(gp_Dir(0.0, 0.0, 1.0))
    pipe.SetTransitionMode(BRepBuilderAPI_TransitionMode.BRepBuilderAPI_RightCorner)
    pipe.Add(TopoDS.Wire(profile), False, False)
    if not pipe.IsReady():
        raise ConstructionError(f"the geometry kernel could not prepare {label}")
    pipe.Build()
    if not pipe.IsDone() or not pipe.MakeSolid():
        raise ConstructionError(f"the geometry kernel could not sweep {label}")
    swept: TopoDS_Shape = pipe.Shape()
    return swept


def _helix_solid(step: ComponentStep, component_name: str) -> TopoDS_Shape:
    if step.diameter is None or step.pitch is None or step.length is None:
        raise ConstructionError(
            f"helix in component {component_name!r} requires diameter, pitch and length"
        )
    radius = step.diameter / 2.0
    depth = max(1.0, step.diameter * 0.08)
    tooth = max(0.5, min(step.pitch * 0.45, step.length * 0.25))
    if tooth >= step.pitch - 1e-4:
        raise ConstructionError(
            f"the helix parameters in component {component_name!r} are invalid: "
            "helix pitch must exceed tooth height"
        )
    spine = _build_helix_spine(radius, 0.5, step.pitch, step.length)
    poly = BRepBuilderAPI_MakePolygon()
    poly.Add(gp_Pnt(radius, 0.0, 0.5))
    poly.Add(gp_Pnt(radius + depth, 0.0, 0.5))
    poly.Add(gp_Pnt(radius + depth, 0.0, 0.5 + tooth))
    poly.Add(gp_Pnt(radius, 0.0, 0.5 + tooth))
    poly.Close()
    if not poly.IsDone():
        raise ConstructionError(f"could not build helix tooth profile for {component_name!r}")
    return _sweep_helix(spine, poly.Wire(), f"helix in component {component_name!r}")


def _coil_solid(step: ComponentStep, component_name: str) -> TopoDS_Shape:
    if (
        step.diameter is None
        or step.width is None
        or step.pitch is None
        or step.length is None
    ):
        raise ConstructionError(
            f"coil in component {component_name!r} requires diameter, width, pitch and length"
        )
    coil_radius = step.diameter / 2.0
    wire_radius = step.width / 2.0
    sweep_height = step.length - step.width
    spine = _build_helix_spine(coil_radius, wire_radius, step.pitch, sweep_height)
    circle = gp_Circ(
        gp_Ax2(gp_Pnt(coil_radius, 0.0, wire_radius), gp_Dir(0.0, 1.0, 0.0)), wire_radius
    )
    edge = BRepBuilderAPI_MakeEdge(circle)
    if not edge.IsDone():
        raise ConstructionError(f"could not build coil wire profile for {component_name!r}")
    wire = BRepBuilderAPI_MakeWire(edge.Edge())
    if not wire.IsDone():
        raise ConstructionError(f"could not build coil wire loop for {component_name!r}")
    return _sweep_helix(spine, wire.Wire(), f"coil spring in component {component_name!r}")


def _cut(
    shape: TopoDS_Shape,
    sketch: ComponentStep,
    cut: ComponentStep,
    component_name: str,
) -> tuple[TopoDS_Shape, bool]:
    depth = _cut_depth(shape, sketch, cut)
    cutter = _prism(_profile_face(sketch), _plane_normal(sketch.plane), depth)
    before = _volume(shape)
    operation = BRepAlgoAPI_Cut(shape, cutter)
    if not operation.IsDone():
        raise ConstructionError(f"the geometry kernel could not cut component {component_name!r}")
    result: TopoDS_Shape = operation.Shape()
    if result.IsNull():
        raise ConstructionError(
            f"the geometry kernel produced an empty cut in component {component_name!r}"
        )
    after = _volume(result)
    if after <= _ZERO_VOLUME_MM3:
        raise ConstructionError(f"the cut in component {component_name!r} removed the whole solid")
    removed = before - after > max(_ZERO_VOLUME_MM3, before * 1e-12)
    _require_publishable(result, f"cut component {component_name!r}")
    return result, removed


def _cross_cut(
    shape: TopoDS_Shape,
    sketch: ComponentStep,
    component_name: str,
) -> tuple[TopoDS_Shape, bool]:
    """Cut a cross hole straight through the whole solid, both ways."""
    normal = _plane_normal(sketch.plane)
    box = _optimal_box(shape)
    if box is None:
        raise ConstructionError("the cross hole cannot measure the current solid")
    minimum, maximum = box
    reach = 0.0
    for x in (minimum[0], maximum[0]):
        for y in (minimum[1], maximum[1]):
            for z in (minimum[2], maximum[2]):
                reach = max(reach, abs(x * normal[0] + y * normal[1] + z * normal[2]))
    depth = reach + THROUGH_ALL_MARGIN_MM
    start = _translated(
        _profile_face(sketch),
        (-normal[0] * depth, -normal[1] * depth, -normal[2] * depth),
    )
    cutter = _prism(start, normal, depth * 2.0)
    before = _volume(shape)
    operation = BRepAlgoAPI_Cut(shape, cutter)
    if not operation.IsDone():
        raise ConstructionError(f"the geometry kernel could not cut component {component_name!r}")
    result: TopoDS_Shape = operation.Shape()
    if result.IsNull():
        raise ConstructionError(
            f"the geometry kernel produced an empty cut in component {component_name!r}"
        )
    after = _volume(result)
    if after <= _ZERO_VOLUME_MM3:
        raise ConstructionError(f"the cut in component {component_name!r} removed the whole solid")
    removed = before - after > max(_ZERO_VOLUME_MM3, before * 1e-12)
    _require_publishable(result, f"cut component {component_name!r}")
    return result, removed


def _normal_extents(
    shape: TopoDS_Shape,
    normal: tuple[float, float, float],
    label: str,
) -> tuple[float, float]:
    """Return the current solid's projection range along ``normal``."""
    box = _optimal_box(shape)
    if box is None:
        raise ConstructionError(f"the {label} cannot measure the current solid")
    minimum, maximum = box
    low = math.inf
    high = -math.inf
    for x in (minimum[0], maximum[0]):
        for y in (minimum[1], maximum[1]):
            for z in (minimum[2], maximum[2]):
                projected = x * normal[0] + y * normal[1] + z * normal[2]
                low = min(low, projected)
                high = max(high, projected)
    return low, high


def _shifted_world(
    plane: str,
    u: float,
    v: float,
    offset: float,
    normal: tuple[float, float, float],
) -> tuple[float, float, float]:
    point = _to_world(plane, u, v)
    return (
        point[0] + normal[0] * offset,
        point[1] + normal[1] * offset,
        point[2] + normal[2] * offset,
    )


def _shifted_circle_face(
    plane: str,
    u: float,
    v: float,
    radius: float,
    offset: float,
) -> TopoDS_Shape:
    normal = _plane_normal(plane)
    centre = _shifted_world(plane, u, v, offset, normal)
    axis = gp_Ax2(gp_Pnt(centre[0], centre[1], centre[2]), gp_Dir(normal[0], normal[1], normal[2]))
    circle = gp_Circ(axis, radius)
    edge_builder = BRepBuilderAPI_MakeEdge(circle)
    if not edge_builder.IsDone():
        raise ConstructionError("the geometry kernel could not build the circle edge")
    wire_builder = BRepBuilderAPI_MakeWire(edge_builder.Edge())
    if not wire_builder.IsDone():
        raise ConstructionError("the geometry kernel could not build the circle wire")
    face_builder = BRepBuilderAPI_MakeFace(wire_builder.Wire())
    if not face_builder.IsDone():
        raise ConstructionError("the geometry kernel could not build the circle face")
    face: TopoDS_Shape = face_builder.Face()
    return face


def _shifted_polygon_face(
    plane: str,
    vertices: Sequence[tuple[float, float]],
    offset: float,
) -> TopoDS_Shape:
    normal = _plane_normal(plane)
    polygon = BRepBuilderAPI_MakePolygon()
    for u, v in vertices:
        point = _shifted_world(plane, u, v, offset, normal)
        polygon.Add(gp_Pnt(point[0], point[1], point[2]))
    polygon.Close()
    if not polygon.IsDone():
        raise ConstructionError("the geometry kernel could not close the rectangle")
    face_builder = BRepBuilderAPI_MakeFace(polygon.Wire())
    if not face_builder.IsDone():
        raise ConstructionError("the geometry kernel could not build the rectangle face")
    face: TopoDS_Shape = face_builder.Face()
    return face


def _cut_solid(
    shape: TopoDS_Shape,
    cutter: TopoDS_Shape,
    component_name: str,
) -> TopoDS_Shape:
    operation = BRepAlgoAPI_Cut(shape, cutter)
    if not operation.IsDone():
        raise ConstructionError(f"the geometry kernel could not cut component {component_name!r}")
    result: TopoDS_Shape = operation.Shape()
    if result.IsNull():
        raise ConstructionError(
            f"the geometry kernel produced an empty cut in component {component_name!r}"
        )
    after = _volume(result)
    if after <= _ZERO_VOLUME_MM3:
        raise ConstructionError(f"the cut in component {component_name!r} removed the whole solid")
    _require_publishable(result, f"cut component {component_name!r}")
    return result


def _counterbore_cut(
    shape: TopoDS_Shape,
    step: ComponentStep,
    component_name: str,
) -> tuple[TopoDS_Shape, bool]:
    """Cut a stepped counterbore from the plane's positive-normal top face."""
    if step.diameter is None or step.width is None or step.height is None:
        raise ConstructionError(
            f"counterbore in component {component_name!r} requires diameter, width and height"
        )
    if step.width <= step.diameter:
        raise ConstructionError(
            f"counterbore in component {component_name!r} requires a width larger than its diameter"
        )
    if step.length is not None and step.length <= step.height:
        raise ConstructionError(
            f"counterbore in component {component_name!r} requires a pilot length "
            "larger than its height"
        )
    plane = step.plane
    normal = _plane_normal(plane)
    minimum, maximum = _normal_extents(shape, normal, "counterbore")
    overhang = 0.5
    before = _volume(shape)

    head_face = _shifted_circle_face(
        plane, step.x, step.y, step.width / 2.0, maximum - step.height
    )
    head_cutter = _prism(head_face, normal, step.height + overhang)
    result = _cut_solid(shape, head_cutter, component_name)

    if step.length is not None:
        pilot_face = _shifted_circle_face(
            plane, step.x, step.y, step.diameter / 2.0, maximum - step.length
        )
        pilot_cutter = _prism(pilot_face, normal, step.length + overhang)
    else:
        start = minimum - THROUGH_ALL_MARGIN_MM
        end = maximum + THROUGH_ALL_MARGIN_MM
        pilot_face = _shifted_circle_face(
            plane, step.x, step.y, step.diameter / 2.0, start
        )
        pilot_cutter = _prism(pilot_face, normal, end - start)
    result = _cut_solid(result, pilot_cutter, component_name)

    after = _volume(result)
    removed = before - after > max(_ZERO_VOLUME_MM3, before * 1e-12)
    return result, removed


def _slot_cut(
    shape: TopoDS_Shape,
    step: ComponentStep,
    component_name: str,
) -> tuple[TopoDS_Shape, bool]:
    """Cut a rounded-end slot from the plane's positive-normal top face."""
    if step.width is None or step.length is None:
        raise ConstructionError(
            f"slot in component {component_name!r} requires width and length"
        )
    if step.length <= step.width:
        raise ConstructionError(
            f"slot in component {component_name!r} requires a length larger than its width"
        )
    angle = 0.0 if step.angle is None else step.angle
    if angle > 360.0:
        raise ConstructionError(
            f"slot in component {component_name!r} requires an angle in (0, 360]"
        )
    plane = step.plane
    normal = _plane_normal(plane)
    minimum, maximum = _normal_extents(shape, normal, "slot")
    overhang = 0.5
    if step.height is not None:
        start = maximum - step.height
        span = step.height + overhang
    else:
        start = minimum - THROUGH_ALL_MARGIN_MM
        end = maximum + THROUGH_ALL_MARGIN_MM
        span = end - start

    half_span = (step.length - step.width) / 2.0
    radians = math.radians(angle)
    cos_a = math.cos(radians)
    sin_a = math.sin(radians)
    axis = (cos_a, sin_a)
    across = (-sin_a, cos_a)
    cx, cy = step.x, step.y
    half_width = step.width / 2.0
    corners = (
        (
            cx + half_span * axis[0] + half_width * across[0],
            cy + half_span * axis[1] + half_width * across[1],
        ),
        (
            cx - half_span * axis[0] + half_width * across[0],
            cy - half_span * axis[1] + half_width * across[1],
        ),
        (
            cx - half_span * axis[0] - half_width * across[0],
            cy - half_span * axis[1] - half_width * across[1],
        ),
        (
            cx + half_span * axis[0] - half_width * across[0],
            cy + half_span * axis[1] - half_width * across[1],
        ),
    )
    rectangle_face = _shifted_polygon_face(plane, corners, start)
    rectangle_solid = _prism(rectangle_face, normal, span)

    first_face = _shifted_circle_face(
        plane,
        cx - half_span * axis[0],
        cy - half_span * axis[1],
        half_width,
        start,
    )
    first_solid = _prism(first_face, normal, span)
    second_face = _shifted_circle_face(
        plane,
        cx + half_span * axis[0],
        cy + half_span * axis[1],
        half_width,
        start,
    )
    second_solid = _prism(second_face, normal, span)

    cutter = _fuse(_fuse(rectangle_solid, first_solid, component_name), second_solid, component_name)
    before = _volume(shape)
    result = _cut_solid(shape, cutter, component_name)
    after = _volume(result)
    removed = before - after > max(_ZERO_VOLUME_MM3, before * 1e-12)
    return result, removed


def _profile_u_range(sketch: ComponentStep) -> tuple[float, float]:
    if sketch.profile == "rectangle":
        return sketch.x, sketch.x + (sketch.width or 0.0)
    if sketch.profile == "polygon" and sketch.points is not None:
        us = [point[0] for point in sketch.points]
        return sketch.x + min(us), sketch.x + max(us)
    radius = (sketch.diameter or 0.0) / 2.0
    return sketch.x - radius, sketch.x + radius


def _rust_float(value: float) -> str:
    """Render a float the way Rust's ``{}`` does, so both messages match."""
    if value == int(value) and abs(value) < 1e16:
        return str(int(value))
    return repr(value)


def _cut_depth(shape: TopoDS_Shape, sketch: ComponentStep, cut: ComponentStep) -> float:
    if cut.length is not None:
        return cut.length
    normal = _plane_normal(sketch.plane)
    box = _optimal_box(shape)
    if box is None:
        raise ConstructionError("the pocket cannot measure the current solid")
    minimum, maximum = box
    corners = (
        (minimum[0], minimum[1], minimum[2]),
        (minimum[0], minimum[1], maximum[2]),
        (minimum[0], maximum[1], minimum[2]),
        (minimum[0], maximum[1], maximum[2]),
        (maximum[0], minimum[1], minimum[2]),
        (maximum[0], minimum[1], maximum[2]),
        (maximum[0], maximum[1], minimum[2]),
        (maximum[0], maximum[1], maximum[2]),
    )
    highest = max(x * normal[0] + y * normal[1] + z * normal[2] for x, y, z in corners)
    # The sketch plane passes through the component-local origin. Cutting a
    # little past the body is safe; cutting short leaves a membrane.
    return max(0.0, highest) + THROUGH_ALL_MARGIN_MM


def cut_depth_for(shape: TopoDS_Shape, plane: str) -> float:
    """Return a through-all cut depth for ``shape`` on ``plane``."""
    normal = _plane_normal(plane)
    box = _optimal_box(shape)
    if box is None:
        raise ConstructionError("the pocket cannot measure the current solid")
    minimum, maximum = box
    extents = [abs(maximum[axis] - minimum[axis]) for axis in range(3)]
    axis = max(range(3), key=lambda candidate: abs(normal[candidate]))
    span = extents[axis]
    max_extent = max(extents)
    return max(span, max_extent) * 4.0 + 4.0


_cut_depth_for = cut_depth_for


# --------------------------------------------------------------------- assembly


def _assemble(
    script: ConstructionScript,
    compiled: Sequence[CompiledComponent],
) -> tuple[TopoDS_Shape, bool]:
    placed = {component.name: component.placed_shape for component in compiled}
    ordered = [component.name for component in compiled]
    fuse_names: set[str] = set()
    for step in script.assembly:
        if step.op == "fuse":
            fuse_names.update(step.components)
    if not fuse_names:
        shapes = [placed[name] for name in ordered]
        return _compound(shapes), False

    fused_names = [name for name in ordered if name in fuse_names]
    fused_shape = placed[fused_names[0]]
    for name in fused_names[1:]:
        fused_shape = _fuse(fused_shape, placed[name], "assembly")
    remaining = [placed[name] for name in ordered if name not in fuse_names]
    if remaining:
        return _compound([fused_shape, *remaining]), True
    return fused_shape, True


def _fuse(left: TopoDS_Shape, right: TopoDS_Shape, label: str) -> TopoDS_Shape:
    operation = BRepAlgoAPI_Fuse(left, right)
    if not operation.IsDone():
        raise ConstructionError(f"the geometry kernel could not fuse {label}")
    result: TopoDS_Shape = operation.Shape()
    if result.IsNull():
        raise ConstructionError(f"the geometry kernel produced an empty fuse for {label}")
    return result


def boolean_common(
    left: TopoDS_Shape,
    right: TopoDS_Shape,
    label: str = "common",
) -> TopoDS_Shape:
    """Return the exact intersection of ``left`` and ``right``."""
    operation = BRepAlgoAPI_Common(left, right)
    if not operation.IsDone():
        raise ConstructionError(f"the geometry kernel could not compute the common of {label}")
    result: TopoDS_Shape = operation.Shape()
    if result.IsNull():
        raise ConstructionError(f"the geometry kernel produced an empty common for {label}")
    return result


def _unique_edges(shape: TopoDS_Shape) -> list[TopoDS_Shape]:
    """Return every non-degenerated edge of ``shape`` exactly once."""
    edge_map = IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher()
    TopExp.MapShapes_s(shape, TopAbs_EDGE, edge_map)
    edges: list[TopoDS_Shape] = []
    for index in range(1, edge_map.Extent() + 1):
        edge = TopoDS.Edge(edge_map.FindKey(index))
        if BRep_Tool.Degenerated_s(edge):
            continue
        edges.append(edge)
    return edges


def fillet_all_edges(
    shape: TopoDS_Shape,
    radius: float,
    label: str = "shape",
) -> TopoDS_Shape:
    """Round every edge of ``shape`` with the same radius."""
    if not math.isfinite(radius) or radius <= 0.0:
        raise ConstructionError("the fillet radius must be a positive finite number")
    fillet = BRepFilletAPI_MakeFillet(shape)
    edges = _unique_edges(shape)
    for edge in edges:
        fillet.Add(radius, edge)
    if not edges:
        raise ConstructionError(f"the geometry kernel found no edges to fillet on {label}")
    fillet.Build()
    if not fillet.IsDone():
        raise ConstructionError(f"the geometry kernel could not fillet {label}")
    result: TopoDS_Shape = fillet.Shape()
    if result.IsNull():
        raise ConstructionError(f"the geometry kernel produced an empty fillet for {label}")
    return result


def _chamfer_all_edges(
    shape: TopoDS_Shape,
    distance: float,
    component_name: str,
) -> TopoDS_Shape:
    """Bevel every edge of ``shape`` with the same symmetric distance."""
    if not math.isfinite(distance) or distance <= 0.0:
        raise ConstructionError("the chamfer distance must be a positive finite number")
    chamfer = BRepFilletAPI_MakeChamfer(shape)
    edges = _unique_edges(shape)
    for edge in edges:
        chamfer.Add(distance, edge)
    if not edges:
        raise ConstructionError(
            f"the geometry kernel found no edges to chamfer on {component_name}"
        )
    chamfer.Build()
    if not chamfer.IsDone():
        raise ConstructionError(f"the geometry kernel could not chamfer {component_name}")
    result: TopoDS_Shape = chamfer.Shape()
    if result.IsNull():
        raise ConstructionError(
            f"the geometry kernel produced an empty chamfer for {component_name}"
        )
    return result


def detect_assembly_clashes(placed: Sequence[tuple[str, TopoDS_Shape]]) -> list[str]:
    """Report every pair of placed components with a positive overlap volume."""
    clashes: list[str] = []
    for i in range(len(placed)):
        for j in range(i + 1, len(placed)):
            first_name, first_shape = placed[i]
            second_name, second_shape = placed[j]
            common = boolean_common(
                first_shape,
                second_shape,
                f"components '{first_name}' and '{second_name}'",
            )
            volume = _volume(common)
            if volume > _ZERO_VOLUME_MM3:
                clashes.append(
                    f"assembly clash: components '{first_name}' and '{second_name}' "
                    f"intersect (overlap volume {volume:.3f} mm^3)"
                )
    return clashes


def _compound(shapes: Sequence[TopoDS_Shape]) -> TopoDS_Shape:
    if len(shapes) == 1:
        return shapes[0]
    compound = TopoDS_Compound()
    builder = BRep_Builder()
    builder.MakeCompound(compound)
    for shape in shapes:
        builder.Add(compound, shape)
    result: TopoDS_Shape = compound
    return result


# --------------------------------------------------------------------- geometry


def _profile_face(sketch: ComponentStep) -> TopoDS_Shape:
    if sketch.profile == "rectangle":
        if sketch.width is None or sketch.height is None:
            raise ConstructionError("a rectangle sketch requires width and height")
        u0, v0 = sketch.x, sketch.y
        u1, v1 = u0 + sketch.width, v0 + sketch.height
        points = (
            _to_world(sketch.plane, u0, v0),
            _to_world(sketch.plane, u1, v0),
            _to_world(sketch.plane, u1, v1),
            _to_world(sketch.plane, u0, v1),
        )
        polygon = BRepBuilderAPI_MakePolygon()
        for point in points:
            polygon.Add(gp_Pnt(point[0], point[1], point[2]))
        polygon.Close()
        if not polygon.IsDone():
            raise ConstructionError("the geometry kernel could not close the rectangle")
        face_builder = BRepBuilderAPI_MakeFace(polygon.Wire())
        if not face_builder.IsDone():
            raise ConstructionError("the geometry kernel could not build the rectangle face")
        face: TopoDS_Shape = face_builder.Face()
        return face

    if sketch.profile == "polygon":
        if sketch.points is None:
            raise ConstructionError("a polygon sketch requires points")
        polygon = BRepBuilderAPI_MakePolygon()
        for u, v in sketch.points:
            point = _to_world(sketch.plane, sketch.x + u, sketch.y + v)
            polygon.Add(gp_Pnt(point[0], point[1], point[2]))
        polygon.Close()
        if not polygon.IsDone():
            raise ConstructionError("the geometry kernel could not close the rectangle")
        face_builder = BRepBuilderAPI_MakeFace(polygon.Wire())
        if not face_builder.IsDone():
            raise ConstructionError("the geometry kernel could not build the rectangle face")
        polygon_face: TopoDS_Shape = face_builder.Face()
        return polygon_face

    if sketch.profile == "circle":
        if sketch.diameter is None:
            raise ConstructionError("a circle sketch requires a diameter")
        centre = _to_world(sketch.plane, sketch.x, sketch.y)
        axis = gp_Ax2(
            gp_Pnt(centre[0], centre[1], centre[2]),
            gp_Dir(*_plane_normal(sketch.plane)),
        )
        circle = gp_Circ(axis, sketch.diameter / 2.0)
        edge_builder = BRepBuilderAPI_MakeEdge(circle)
        if not edge_builder.IsDone():
            raise ConstructionError("the geometry kernel could not build the circle edge")
        wire_builder = BRepBuilderAPI_MakeWire(edge_builder.Edge())
        if not wire_builder.IsDone():
            raise ConstructionError("the geometry kernel could not build the circle wire")
        face_builder = BRepBuilderAPI_MakeFace(wire_builder.Wire())
        if not face_builder.IsDone():
            raise ConstructionError("the geometry kernel could not build the circle face")
        face = face_builder.Face()
        return face

    raise ConstructionError(f"{UNSUPPORTED_PREFIX}sketch profile {sketch.profile!r}")


def _prism(
    face: TopoDS_Shape,
    direction: tuple[float, float, float],
    length: float,
) -> TopoDS_Shape:
    vector = gp_Vec(
        direction[0] * length,
        direction[1] * length,
        direction[2] * length,
    )
    builder = BRepPrimAPI_MakePrism(face, vector)
    if not builder.IsDone():
        raise ConstructionError("the geometry kernel could not extrude the profile")
    shape: TopoDS_Shape = builder.Shape()
    if shape.IsNull():
        raise ConstructionError("the geometry kernel returned an empty extrusion")
    return shape


def _translated(
    shape: TopoDS_Shape,
    translation: tuple[float, float, float],
    rotation: tuple[float, float, float] = (0.0, 0.0, 0.0),
) -> TopoDS_Shape:
    """Rotate about the origin (X, then Y, then Z, in degrees), then move."""
    turned = any(value != 0.0 for value in rotation)
    if not turned and all(abs(value) <= _ZERO_MM for value in translation):
        return shape
    transform = gp_Trsf()
    transform.SetTranslation(gp_Vec(translation[0], translation[1], translation[2]))
    for axis, angle in zip(((0, 0, 1), (0, 1, 0), (1, 0, 0)), rotation[::-1], strict=True):
        if angle != 0.0:
            turn = gp_Trsf()
            turn.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(*axis)), math.radians(angle))
            transform = transform.Multiplied(turn)
    builder = BRepBuilderAPI_Transform(shape, transform, True)
    if not builder.IsDone():
        raise ConstructionError("the geometry kernel could not place a component")
    result: TopoDS_Shape = builder.Shape()
    return result


def _to_world(plane: str, u: float, v: float) -> tuple[float, float, float]:
    if plane == "XY":
        return (u, v, 0.0)
    if plane == "XZ":
        return (u, 0.0, v)
    return (0.0, u, v)


def _plane_normal(plane: str) -> tuple[float, float, float]:
    try:
        return _PLANE_NORMALS[plane]
    except KeyError:
        raise ConstructionError(f"unknown sketch plane {plane!r}") from None


def _negated(vector: tuple[float, float, float]) -> tuple[float, float, float]:
    return (-vector[0], -vector[1], -vector[2])


# --------------------------------------------------------------------- checks


def _optimal_box(
    shape: TopoDS_Shape,
) -> tuple[tuple[float, float, float], tuple[float, float, float]] | None:
    box = Bnd_Box()
    box.SetGap(0.0)
    BRepBndLib.AddOptimal_s(shape, box, True, False)
    if box.IsVoid():
        return None
    minimum = box.CornerMin()
    maximum = box.CornerMax()
    return (
        (minimum.X(), minimum.Y(), minimum.Z()),
        (maximum.X(), maximum.Y(), maximum.Z()),
    )


def _volume(shape: TopoDS_Shape) -> float:
    properties = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape, properties)
    return float(properties.Mass())


def _solid_count(shape: TopoDS_Shape) -> int:
    explorer = TopExp_Explorer(shape, TopAbs_SOLID)
    count = 0
    while explorer.More():
        count += 1
        explorer.Next()
    return count


def _require_publishable(shape: TopoDS_Shape, label: str) -> None:
    if shape.IsNull():
        raise ConstructionError(f"{label} is a null shape")
    if _solid_count(shape) < 1:
        raise ConstructionError(f"{label} contains no solid")
    if _volume(shape) <= _ZERO_VOLUME_MM3:
        raise ConstructionError(f"{label} has zero volume")
    if not BRepCheck_Analyzer(shape).IsValid():
        raise ConstructionError(f"{label} failed the B-Rep validity check")


def _check_budget(started: float, timeout_seconds: float) -> None:
    if time.monotonic() - started > timeout_seconds:
        raise ConstructionError(
            f"the construction script exceeded the {timeout_seconds:g} s compile budget"
        )


__all__ = (
    "DEFAULT_COMPILE_TIMEOUT_SECONDS",
    "SUPPORTED_ASSEMBLY_OPS",
    "SUPPORTED_COMPONENT_OPS",
    "UNSUPPORTED_PREFIX",
    "CompilationResult",
    "CompiledComponent",
    "boolean_common",
    "compile_script",
    "cut_depth_for",
    "detect_assembly_clashes",
    "fillet_all_edges",
)
