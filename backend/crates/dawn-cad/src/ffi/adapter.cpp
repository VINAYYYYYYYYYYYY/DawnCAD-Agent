// Narrow C ABI adapter over OpenCascade for the native `dawn-cad` crate.
//
// Rules enforced here:
//   * every exported function catches Standard_Failure, std::exception and
//     every other exception; nothing crosses the C ABI;
//   * every pointer is owned by exactly one side: shapes/meshes/buffers are
//     heap objects created here and released by the matching `*_free`;
//   * the adapter never formats product/contract messages; it only reports a
//     status code plus a bounded exception class name so Rust owns all
//     user-visible wording;
//   * no file paths or host filesystem access: STEP is read/written through
//     in-memory std::stream objects.
//
// Product semantics (planes, units in the script, cut directions, budgets,
// aliases) live in Rust. This file lowers already-computed points, vectors and
// tolerances to TopoDS shapes and reads back kernel measurements.

#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepAlgoAPI_Section.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepFilletAPI_MakeChamfer.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepGProp.hxx>
#include <BRepLib.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GCE2d_MakeSegment.hxx>
#include <GProp_GProps.hxx>
#include <GCPnts_QuasiUniformDeflection.hxx>
#include <Geom_CylindricalSurface.hxx>
#include <HLRAlgo_Projector.hxx>
#include <HLRBRep_Algo.hxx>
#include <HLRBRep_HLRToShape.hxx>
#include <IFSelect_ReturnStatus.hxx>
#include <Interface_Static.hxx>
#include <Message_ProgressIndicator.hxx>
#include <Poly_Triangulation.hxx>
#include <ShapeAnalysis_FreeBounds.hxx>
#include <Standard_Failure.hxx>
#include <Standard_Version.hxx>
#include <STEPControl_Controller.hxx>
#include <STEPControl_Reader.hxx>
#include <STEPControl_StepModelType.hxx>
#include <STEPControl_Writer.hxx>
#include <STEPCAFControl_Writer.hxx>
#include <XCAFApp_Application.hxx>
#include <XCAFDoc_DocumentTool.hxx>
#include <XCAFDoc_ShapeTool.hxx>
#include <TDataStd_Name.hxx>
#include <TDocStd_Document.hxx>
#include <TopAbs.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopTools_HSequenceOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS_Shape.hxx>
#include <gp_Ax1.hxx>
#include <gp_Ax2.hxx>
#include <gp_Ax3.hxx>
#include <gp_Circ.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Dir.hxx>
#include <gp_Dir2d.hxx>
#include <gp_Pln.hxx>
#include <gp_Pnt.hxx>
#include <gp_Pnt2d.hxx>
#include <gp_Trsf.hxx>
#include <gp_Vec.hxx>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <exception>
#include <istream>
#include <memory>
#include <limits>
#include <new>
#include <ostream>
#include <sstream>
#include <string>
#include <tuple>
#include <vector>

namespace {

constexpr int32_t kOk = 0;
constexpr int32_t kNotDone = 1;
constexpr int32_t kNullResult = 2;
constexpr int32_t kException = 3;
constexpr int32_t kInvalidArgument = 4;
constexpr int32_t kOverVertexBudget = 5;
constexpr int32_t kOverTriangleBudget = 6;
constexpr int32_t kNoTriangles = 7;
constexpr int32_t kVoidBox = 8;
constexpr int32_t kNormalsFailed = 9;
constexpr int32_t kCancelled = 10;

using DawnCadCancelCallback = int32_t (*)(void*);

thread_local DawnCadCancelCallback g_cancel_callback = nullptr;
thread_local void* g_cancel_context = nullptr;

bool check_cancelled() noexcept {
    return g_cancel_callback != nullptr && g_cancel_callback(g_cancel_context) != 0;
}

class DawnCadProgressIndicator : public Message_ProgressIndicator {
public:
    Standard_Boolean UserBreak() override {
        return check_cancelled() ? Standard_True : Standard_False;
    }

    void Show(const Message_ProgressScope&, const Standard_Boolean) override {}
};

void impl_dawn_cad_set_cancel_callback(DawnCadCancelCallback callback, void* context) noexcept {
    g_cancel_callback = callback;
    g_cancel_context = context;
}

constexpr std::size_t kErrorMessageSize = 1024;

struct DawnCadError {
    int32_t code;
    uint32_t message_len;
    char message[kErrorMessageSize];
};

struct DawnCadMeasurement {
    double volume;
    double area;
    double centroid[3];
    double min[3];
    double max[3];
    int64_t solid_count;
    int32_t valid;
    int32_t reserved;
};

struct DawnCadPublishState {
    int64_t solid_count;
    double volume;
    int32_t is_null;
    int32_t valid;
};

struct DawnCadTopology {
    int64_t solids;
    int64_t shells;
    int64_t faces;
    int64_t edges;
    int64_t vertices;
};

struct DawnCadMesh {
    std::vector<double> positions;
    std::vector<double> normals;
    std::vector<uint32_t> indices;
};

struct DawnCadBuffer {
    std::string data;
};

struct DawnCadPolyline {
    // Flat u,v pairs in view-plane millimetres.
    std::vector<double> coordinates;
    bool closed = false;
};

struct DawnCadDrawing {
    std::vector<DawnCadPolyline> visible;
    std::vector<DawnCadPolyline> hidden;
};

struct DawnCadLoop {
    TopoDS_Wire wire;
    std::vector<double> coordinates;
    double length = 0.0;
    double area = 0.0;
    bool area_measured = false;
    bool simple = true;
};

struct DawnCadSection {
    std::vector<DawnCadLoop> loops;
};

struct DawnCadSectionLoopInfo {
    int64_t point_count;
    double length;
    double area;
    int32_t area_measured;
    int32_t simple;
    int32_t reserved;
};

struct DawnCadFeatureMeasurement {
    double face_distance, face_area, face_radius, edge_distance, edge_length, edge_radius;
    int32_t face_index, face_kind, edge_index, edge_kind;
};
struct DawnCadCylinderSummary {
    double minimum_diameter;
    int32_t total_faces, below_threshold;
};

constexpr size_t kMaxStepCylinderDatums = 24;
constexpr size_t kMaxStepPlaneDatums = 12;

struct DawnCadCylinderDatum {
    double origin[3];
    double axis[3];
    double diameter;
    double length;
    int32_t is_hole;
    int32_t reserved;
};

struct DawnCadPlaneDatum {
    double origin[3];
    double normal[3];
    double offset;
    double area;
};

struct DawnCadStepDatums {
    uint32_t cylinder_count;
    uint32_t plane_count;
    DawnCadCylinderDatum cylinders[kMaxStepCylinderDatums];
    DawnCadPlaneDatum planes[kMaxStepPlaneDatums];
};

constexpr double kGeometryEpsilon = 1e-9;
constexpr double kSectionWireTolerance = 1e-6;

struct PlaneProjection {
    double u[3];
    double v[3];
};

void project_point(const PlaneProjection& projection, const gp_Pnt& point, double& u,
                   double& v) {
    u = point.X() * projection.u[0] + point.Y() * projection.u[1] +
        point.Z() * projection.u[2];
    v = point.X() * projection.v[0] + point.Y() * projection.v[1] +
        point.Z() * projection.v[2];
}

void clear_error(DawnCadError* error) {
    if (error == nullptr) {
        return;
    }
    error->code = kOk;
    error->message_len = 0;
    error->message[0] = '\0';
}

void set_error(DawnCadError* error, int32_t code, const char* text) {
    if (error == nullptr) {
        return;
    }
    error->code = code;
    const char* source = text != nullptr ? text : "";
    // Bounded scan: never read past the fixed transport buffer even if a
    // caller ever passes an unterminated or very long message.
    std::size_t length = 0;
    while (length < kErrorMessageSize && source[length] != '\0') {
        ++length;
    }
    if (length > 0) {
        std::memcpy(error->message, source, length);
    }
    error->message_len = static_cast<uint32_t>(length);
}

void set_exception(DawnCadError* error) {
    set_error(error, kException, "unknown");
}

const char* exception_class(const Standard_Failure& failure) {
    const Handle(Standard_Type)& type = failure.DynamicType();
    if (type.IsNull()) {
        return "Standard_Failure";
    }
    const char* name = type->Name();
    return name != nullptr ? name : "Standard_Failure";
}

const TopoDS_Shape* as_shape(const void* handle) {
    return static_cast<const TopoDS_Shape*>(handle);
}

TopoDS_Shape* as_shape(void* handle) {
    return static_cast<TopoDS_Shape*>(handle);
}

void* new_shape(const TopoDS_Shape& shape) {
    return new TopoDS_Shape(shape);
}

bool finite3(double x, double y, double z) {
    return std::isfinite(x) && std::isfinite(y) && std::isfinite(z);
}

// ---------------------------------------------------------------------------
// Version and shape lifetime
// ---------------------------------------------------------------------------

const char* impl_dawn_cad_occt_version() noexcept {
    return OCC_VERSION_COMPLETE;
}

void* impl_dawn_cad_shape_new_null(DawnCadError* error) noexcept {
    clear_error(error);
    try {
        return new TopoDS_Shape();
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return nullptr;
    } catch (const std::exception&) {
        set_exception(error);
        return nullptr;
    } catch (...) {
        set_exception(error);
        return nullptr;
    }
}

void* impl_dawn_cad_shape_copy(const void* handle, DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr) {
        set_error(error, kInvalidArgument, "shape");
        return nullptr;
    }
    try {
        return new TopoDS_Shape(*as_shape(handle));
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return nullptr;
    } catch (const std::exception&) {
        set_exception(error);
        return nullptr;
    } catch (...) {
        set_exception(error);
        return nullptr;
    }
}

void impl_dawn_cad_shape_free(void* handle) noexcept {
    delete as_shape(handle);
}

int32_t impl_dawn_cad_shape_is_null(const void* handle) noexcept {
    if (handle == nullptr) {
        return 1;
    }
    return as_shape(handle)->IsNull() ? 1 : 0;
}

int64_t impl_dawn_cad_shape_solid_count(const void* handle, DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr) {
        set_error(error, kInvalidArgument, "shape");
        return -1;
    }
    try {
        const TopoDS_Shape& shape = *as_shape(handle);
        TopExp_Explorer explorer(shape, TopAbs_SOLID);
        int64_t count = 0;
        while (explorer.More()) {
            ++count;
            explorer.Next();
        }
        return count;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return -1;
    } catch (const std::exception&) {
        set_exception(error);
        return -1;
    } catch (...) {
        set_exception(error);
        return -1;
    }
}

// ---------------------------------------------------------------------------
// Measurement
// ---------------------------------------------------------------------------

int32_t impl_dawn_cad_shape_is_valid(const void* handle, int32_t* out,
                                 DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr || out == nullptr) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        const TopoDS_Shape& shape = *as_shape(handle);
        *out = BRepCheck_Analyzer(shape).IsValid() ? 1 : 0;
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_shape_publish_state(const void* handle, DawnCadPublishState* out,
                                 DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr || out == nullptr) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        const TopoDS_Shape& shape = *as_shape(handle);
        if (shape.IsNull()) {
            out->solid_count = 0;
            out->volume = 0.0;
            out->is_null = 1;
            out->valid = 0;
            return kOk;
        }
        TopExp_Explorer explorer(shape, TopAbs_SOLID);
        int64_t count = 0;
        while (explorer.More()) {
            ++count;
            explorer.Next();
        }
        GProp_GProps props;
        BRepGProp::VolumeProperties(shape, props, Standard_False, Standard_False);
        out->solid_count = count;
        out->volume = props.Mass();
        out->is_null = 0;
        out->valid = BRepCheck_Analyzer(shape).IsValid() ? 1 : 0;
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_shape_topology(const void* handle, DawnCadTopology* out,
                                 DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr || out == nullptr) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        const TopoDS_Shape& shape = *as_shape(handle);
        auto count = [&shape](TopAbs_ShapeEnum kind) -> int64_t {
            TopTools_IndexedMapOfShape map;
            TopExp::MapShapes(shape, kind, map);
            return static_cast<int64_t>(map.Extent());
        };
        out->solids = count(TopAbs_SOLID);
        out->shells = count(TopAbs_SHELL);
        out->faces = count(TopAbs_FACE);
        out->edges = count(TopAbs_EDGE);
        out->vertices = count(TopAbs_VERTEX);
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_shape_volume(const void* handle, double* out, DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr || out == nullptr) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        GProp_GProps props;
        BRepGProp::VolumeProperties(*as_shape(handle), props, Standard_False, Standard_False);
        *out = props.Mass();
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_shape_distance(const void* left, const void* right, double* out, DawnCadError* error) noexcept {
    clear_error(error);
    if (left == nullptr || right == nullptr || out == nullptr) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        BRepExtrema_DistShapeShape distance(*as_shape(left), *as_shape(right));
        if (!distance.IsDone() || distance.NbSolution() == 0) return kNotDone;
        *out = distance.Value();
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure)); return kException;
    } catch (...) {
        set_exception(error); return kException;
    }
}

int32_t impl_dawn_cad_feature_at(const void* handle, double x, double y, double z,
                                 DawnCadFeatureMeasurement* out, DawnCadError* error) noexcept {
    clear_error(error);
    if (!handle || !out || !finite3(x, y, z)) { set_error(error, kInvalidArgument, "arguments"); return kInvalidArgument; }
    try {
        const TopoDS_Shape& shape = *as_shape(handle);
        TopTools_IndexedMapOfShape faces, edges;
        TopExp::MapShapes(shape, TopAbs_FACE, faces);
        TopExp::MapShapes(shape, TopAbs_EDGE, edges);
        if (faces.Extent() < 1 || edges.Extent() < 1 || faces.Extent() > 2000 || edges.Extent() > 5000) {
            set_error(error, kInvalidArgument, "topology limits"); return kInvalidArgument;
        }
        const TopoDS_Shape point = BRepBuilderAPI_MakeVertex(gp_Pnt(x, y, z)).Vertex();
        double face_distance = std::numeric_limits<double>::infinity();
        double edge_distance = std::numeric_limits<double>::infinity();
        int face_index = 0, edge_index = 0;
        for (int i = 1; i <= faces.Extent(); ++i) {
            BRepExtrema_DistShapeShape distance(point, faces(i));
            if (!distance.IsDone() || distance.NbSolution() == 0) { set_error(error, kNotDone, "face distance"); return kNotDone; }
            if (distance.Value() < face_distance) { face_distance = distance.Value(); face_index = i; }
        }
        for (int i = 1; i <= edges.Extent(); ++i) {
            BRepExtrema_DistShapeShape distance(point, edges(i));
            if (!distance.IsDone() || distance.NbSolution() == 0) { set_error(error, kNotDone, "edge distance"); return kNotDone; }
            if (distance.Value() < edge_distance) { edge_distance = distance.Value(); edge_index = i; }
        }
        const TopoDS_Face face = TopoDS::Face(faces(face_index));
        const TopoDS_Edge edge = TopoDS::Edge(edges(edge_index));
        GProp_GProps face_props, edge_props;
        BRepGProp::SurfaceProperties(face, face_props, Standard_False, Standard_False);
        BRepGProp::LinearProperties(edge, edge_props, Standard_False, Standard_False);
        BRepAdaptor_Surface surface(face, Standard_True);
        BRepAdaptor_Curve curve(edge);
        int face_kind = 0, edge_kind = 0;
        double face_radius = -1, edge_radius = -1;
        if (surface.GetType() == GeomAbs_Plane) face_kind = 1;
        else if (surface.GetType() == GeomAbs_Cylinder) { face_kind = 2; face_radius = surface.Cylinder().Radius(); }
        else if (surface.GetType() == GeomAbs_Sphere) { face_kind = 3; face_radius = surface.Sphere().Radius(); }
        if (curve.GetType() == GeomAbs_Line) edge_kind = 1;
        else if (curve.GetType() == GeomAbs_Circle) { edge_kind = 2; edge_radius = curve.Circle().Radius(); }
        *out = {face_distance, face_props.Mass(), face_radius, edge_distance, edge_props.Mass(), edge_radius, face_index, face_kind, edge_index, edge_kind};
        return kOk;
    } catch (const Standard_Failure& failure) { set_error(error, kException, exception_class(failure)); return kException;
    } catch (...) { set_exception(error); return kException; }
}

int32_t impl_dawn_cad_cylinders(const void* handle, double threshold, DawnCadCylinderSummary* out, DawnCadError* error) noexcept {
    clear_error(error);
    if (!handle || !out || !std::isfinite(threshold) || threshold < 0) { set_error(error, kInvalidArgument, "arguments"); return kInvalidArgument; }
    try {
        TopTools_IndexedMapOfShape faces;
        TopExp::MapShapes(*as_shape(handle), TopAbs_FACE, faces);
        if (faces.Extent() > 2000) { set_error(error, kInvalidArgument, "topology limits"); return kInvalidArgument; }
        int count = 0, below = 0;
        double minimum = std::numeric_limits<double>::infinity();
        for (int i = 1; i <= faces.Extent(); ++i) {
            const BRepAdaptor_Surface surface(TopoDS::Face(faces(i)), Standard_True);
            if (surface.GetType() != GeomAbs_Cylinder) continue;
            const double diameter = surface.Cylinder().Radius() * 2.0;
            if (!std::isfinite(diameter) || diameter <= 0) { set_error(error, kInvalidArgument, "cylinder diameter"); return kInvalidArgument; }
            ++count;
            if (diameter < threshold) ++below;
            minimum = std::min(minimum, diameter);
        }
        *out = {count ? minimum : -1.0, count, below};
        return kOk;
    } catch (const Standard_Failure& failure) { set_error(error, kException, exception_class(failure)); return kException;
    } catch (...) { set_exception(error); return kException; }
}

double project_along_axis(const gp_Pnt& point, const gp_Pnt& origin, const gp_Dir& axis) {
    return (point.X() - origin.X()) * axis.X() +
           (point.Y() - origin.Y()) * axis.Y() +
           (point.Z() - origin.Z()) * axis.Z();
}

int32_t impl_dawn_cad_extract_step_datums(const void* handle, DawnCadStepDatums* out,
                                          DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr || out == nullptr) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    std::memset(out, 0, sizeof(*out));
    try {
        const TopoDS_Shape& shape = *as_shape(handle);
        if (shape.IsNull()) {
            set_error(error, kInvalidArgument, "null shape");
            return kInvalidArgument;
        }

        struct CylinderCandidate {
            gp_Pnt origin;
            gp_Dir axis;
            double diameter;
            double length;
            bool is_hole;
        };
        struct PlaneCandidate {
            gp_Pnt origin;
            gp_Dir normal;
            double offset;
            double area;
        };

        TopTools_IndexedMapOfShape faces;
        TopExp::MapShapes(shape, TopAbs_FACE, faces);
        const int total_faces = faces.Extent();
        const int inspect_limit = std::min(total_faces, 4000);
        std::vector<CylinderCandidate> cylinders;
        std::vector<PlaneCandidate> planes;

        for (int index = 1; index <= inspect_limit; ++index) {
            const TopoDS_Face face = TopoDS::Face(faces(index));
            const BRepAdaptor_Surface surface(face, Standard_True);

            if (surface.GetType() == GeomAbs_Cylinder) {
                const gp_Cylinder cyl = surface.Cylinder();
                const double dia = cyl.Radius() * 2.0;
                if (!std::isfinite(dia) || dia <= 0.01 || dia > 10000.0) {
                    continue;
                }
                const gp_Pnt loc = cyl.Location();
                const gp_Dir raw_dir = cyl.Axis().Direction();
                double ax = raw_dir.X();
                double ay = raw_dir.Y();
                double az = raw_dir.Z();
                if (!finite3(ax, ay, az) || !finite3(loc.X(), loc.Y(), loc.Z())) {
                    continue;
                }
                if (std::abs(ax) > 1e-6) {
                    if (ax < 0.0) { ax = -ax; ay = -ay; az = -az; }
                } else if (std::abs(ay) > 1e-6) {
                    if (ay < 0.0) { ax = -ax; ay = -ay; az = -az; }
                } else if (std::abs(az) > 1e-6) {
                    if (az < 0.0) { ax = -ax; ay = -ay; az = -az; }
                }
                const gp_Dir axis(ax, ay, az);

                const double v_first = surface.FirstVParameter();
                const double v_last = surface.LastVParameter();
                if (!std::isfinite(v_first) || !std::isfinite(v_last)) {
                    continue;
                }
                const double u_first = surface.FirstUParameter();
                if (!std::isfinite(u_first)) {
                    continue;
                }
                const gp_Pnt p1 = surface.Value(u_first, v_first);
                const gp_Pnt p2 = surface.Value(u_first, v_last);
                if (!finite3(p1.X(), p1.Y(), p1.Z()) ||
                    !finite3(p2.X(), p2.Y(), p2.Z())) {
                    continue;
                }
                const double t1 = project_along_axis(p1, loc, axis);
                const double t2 = project_along_axis(p2, loc, axis);
                const double t_min = std::min(t1, t2);
                const double t_max = std::max(t1, t2);
                const double length = t_max - t_min;
                if (!std::isfinite(length) || length <= 1e-4 || length > 100000.0) {
                    continue;
                }
                const double mid_t = 0.5 * (t_min + t_max);
                const gp_Pnt origin(loc.X() + axis.X() * mid_t,
                                    loc.Y() + axis.Y() * mid_t,
                                    loc.Z() + axis.Z() * mid_t);
                if (!finite3(origin.X(), origin.Y(), origin.Z()) ||
                    std::abs(origin.X()) > 100000.0 ||
                    std::abs(origin.Y()) > 100000.0 ||
                    std::abs(origin.Z()) > 100000.0) {
                    continue;
                }
                const bool is_hole =
                    (face.Orientation() == TopAbs_REVERSED) != (!cyl.Direct());

                bool merged = false;
                for (CylinderCandidate& existing : cylinders) {
                    if (existing.is_hole != is_hole) {
                        continue;
                    }
                    if (std::abs(existing.diameter - dia) > 0.05) {
                        continue;
                    }
                    const gp_Dir& ea = existing.axis;
                    const double dot = ea.X() * axis.X() + ea.Y() * axis.Y() +
                                       ea.Z() * axis.Z();
                    if (std::abs(dot) < 0.9999) {
                        continue;
                    }
                    const gp_Pnt& eo = existing.origin;
                    const double vx = origin.X() - eo.X();
                    const double vy = origin.Y() - eo.Y();
                    const double vz = origin.Z() - eo.Z();
                    const double along = vx * ea.X() + vy * ea.Y() + vz * ea.Z();
                    const double px = vx - along * ea.X();
                    const double py = vy - along * ea.Y();
                    const double pz = vz - along * ea.Z();
                    if (std::sqrt(px * px + py * py + pz * pz) > 0.05) {
                        continue;
                    }
                    const double half = existing.length * 0.5;
                    const double n1 = project_along_axis(p1, eo, ea);
                    const double n2 = project_along_axis(p2, eo, ea);
                    const double n_min = std::min(n1, n2);
                    const double n_max = std::max(n1, n2);
                    const double gap = std::max(n_min, -half) - std::min(n_max, half);
                    if (gap > 0.1) {
                        continue;
                    }
                    const double union_lo = std::min(n_min, -half);
                    const double union_hi = std::max(n_max, half);
                    const double new_length = union_hi - union_lo;
                    const double new_mid = 0.5 * (union_lo + union_hi);
                    const double nx = eo.X() + ea.X() * new_mid;
                    const double ny = eo.Y() + ea.Y() * new_mid;
                    const double nz = eo.Z() + ea.Z() * new_mid;
                    if (!std::isfinite(new_length) || new_length <= 1e-4 ||
                        new_length > 100000.0 || !finite3(nx, ny, nz) ||
                        std::abs(nx) > 100000.0 || std::abs(ny) > 100000.0 ||
                        std::abs(nz) > 100000.0) {
                        continue;
                    }
                    existing.origin.SetCoord(nx, ny, nz);
                    existing.length = new_length;
                    merged = true;
                    break;
                }
                if (!merged) {
                    cylinders.push_back({origin, axis, dia, length, is_hole});
                }
            } else if (surface.GetType() == GeomAbs_Plane) {
                GProp_GProps props;
                BRepGProp::SurfaceProperties(face, props, Standard_False, Standard_False);
                const double area = props.Mass();
                if (!std::isfinite(area) || area < 1.0) {
                    continue;
                }
                const gp_Pln plane_geom = surface.Plane();
                gp_Dir normal = plane_geom.Axis().Direction();
                if ((face.Orientation() == TopAbs_REVERSED) != (!plane_geom.Direct())) {
                    normal.Reverse();
                }
                if (!finite3(normal.X(), normal.Y(), normal.Z())) {
                    continue;
                }
                const gp_Pnt centroid = props.CentreOfMass();
                if (!finite3(centroid.X(), centroid.Y(), centroid.Z()) ||
                    std::abs(centroid.X()) > 100000.0 ||
                    std::abs(centroid.Y()) > 100000.0 ||
                    std::abs(centroid.Z()) > 100000.0) {
                    continue;
                }
                const double offset = centroid.X() * normal.X() +
                                      centroid.Y() * normal.Y() +
                                      centroid.Z() * normal.Z();
                if (!std::isfinite(offset) || std::abs(offset) > 100000.0) {
                    continue;
                }

                bool merged = false;
                for (PlaneCandidate& existing : planes) {
                    const gp_Dir& en = existing.normal;
                    const double dot = en.X() * normal.X() + en.Y() * normal.Y() +
                                       en.Z() * normal.Z();
                    if (dot < 0.9999) {
                        continue;
                    }
                    if (std::abs(existing.offset - offset) > 0.05) {
                        continue;
                    }
                    const double total = existing.area + area;
                    if (total <= 0.0 || !std::isfinite(total)) {
                        continue;
                    }
                    const double cx = (existing.origin.X() * existing.area +
                                       centroid.X() * area) / total;
                    const double cy = (existing.origin.Y() * existing.area +
                                       centroid.Y() * area) / total;
                    const double cz = (existing.origin.Z() * existing.area +
                                       centroid.Z() * area) / total;
                    const double new_offset = cx * en.X() + cy * en.Y() + cz * en.Z();
                    if (!finite3(cx, cy, cz) || !std::isfinite(new_offset) ||
                        std::abs(cx) > 100000.0 || std::abs(cy) > 100000.0 ||
                        std::abs(cz) > 100000.0 || std::abs(new_offset) > 100000.0) {
                        continue;
                    }
                    existing.origin.SetCoord(cx, cy, cz);
                    existing.area = total;
                    existing.offset = new_offset;
                    merged = true;
                    break;
                }
                if (!merged) {
                    planes.push_back({centroid, normal, offset, area});
                }
            }
        }

        std::sort(cylinders.begin(), cylinders.end(),
                  [](const CylinderCandidate& a, const CylinderCandidate& b) {
                      if (a.is_hole != b.is_hole) {
                          return a.is_hole > b.is_hole;
                      }
                      if (a.diameter != b.diameter) {
                          return a.diameter < b.diameter;
                      }
                      if (a.origin.X() != b.origin.X()) {
                          return a.origin.X() < b.origin.X();
                      }
                      if (a.origin.Y() != b.origin.Y()) {
                          return a.origin.Y() < b.origin.Y();
                      }
                      if (a.origin.Z() != b.origin.Z()) {
                          return a.origin.Z() < b.origin.Z();
                      }
                      return a.length < b.length;
                  });
        std::sort(planes.begin(), planes.end(),
                  [](const PlaneCandidate& a, const PlaneCandidate& b) {
                      if (a.area != b.area) {
                          return a.area > b.area;
                      }
                      if (a.offset != b.offset) {
                          return a.offset < b.offset;
                      }
                      if (a.normal.X() != b.normal.X()) {
                          return a.normal.X() < b.normal.X();
                      }
                      if (a.normal.Y() != b.normal.Y()) {
                          return a.normal.Y() < b.normal.Y();
                      }
                      return a.normal.Z() < b.normal.Z();
                  });

        const size_t cylinder_count =
            std::min(cylinders.size(), kMaxStepCylinderDatums);
        out->cylinder_count = static_cast<uint32_t>(cylinder_count);
        for (size_t i = 0; i < cylinder_count; ++i) {
            const CylinderCandidate& source = cylinders[i];
            DawnCadCylinderDatum& target = out->cylinders[i];
            target.origin[0] = source.origin.X();
            target.origin[1] = source.origin.Y();
            target.origin[2] = source.origin.Z();
            target.axis[0] = source.axis.X();
            target.axis[1] = source.axis.Y();
            target.axis[2] = source.axis.Z();
            target.diameter = source.diameter;
            target.length = source.length;
            target.is_hole = source.is_hole ? 1 : 0;
            target.reserved = 0;
        }

        const size_t plane_count = std::min(planes.size(), kMaxStepPlaneDatums);
        out->plane_count = static_cast<uint32_t>(plane_count);
        for (size_t i = 0; i < plane_count; ++i) {
            const PlaneCandidate& source = planes[i];
            DawnCadPlaneDatum& target = out->planes[i];
            target.origin[0] = source.origin.X();
            target.origin[1] = source.origin.Y();
            target.origin[2] = source.origin.Z();
            target.normal[0] = source.normal.X();
            target.normal[1] = source.normal.Y();
            target.normal[2] = source.normal.Z();
            target.offset = source.offset;
            target.area = source.area;
        }
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_shape_measure(const void* handle, DawnCadMeasurement* out,
                           DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr || out == nullptr) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        const TopoDS_Shape& shape = *as_shape(handle);
        if (shape.IsNull()) {
            set_error(error, kInvalidArgument, "null shape");
            return kInvalidArgument;
        }

        GProp_GProps volume_props;
        BRepGProp::VolumeProperties(shape, volume_props, Standard_False, Standard_False);
        GProp_GProps surface_props;
        BRepGProp::SurfaceProperties(shape, surface_props, Standard_False, Standard_False);

        Bnd_Box box;
        box.SetGap(0.0);
        BRepBndLib::AddOptimal(shape, box, Standard_True, Standard_False);
        if (box.IsVoid()) {
            return kVoidBox;
        }
        const gp_Pnt minimum = box.CornerMin();
        const gp_Pnt maximum = box.CornerMax();
        if (!finite3(minimum.X(), minimum.Y(), minimum.Z()) ||
            !finite3(maximum.X(), maximum.Y(), maximum.Z())) {
            return kVoidBox;
        }

        const gp_Pnt centre = volume_props.CentreOfMass();
        TopExp_Explorer explorer(shape, TopAbs_SOLID);
        int64_t count = 0;
        while (explorer.More()) {
            ++count;
            explorer.Next();
        }

        out->volume = volume_props.Mass();
        out->area = surface_props.Mass();
        out->centroid[0] = centre.X();
        out->centroid[1] = centre.Y();
        out->centroid[2] = centre.Z();
        out->min[0] = minimum.X();
        out->min[1] = minimum.Y();
        out->min[2] = minimum.Z();
        out->max[0] = maximum.X();
        out->max[1] = maximum.Y();
        out->max[2] = maximum.Z();
        out->solid_count = count;
        out->valid = BRepCheck_Analyzer(shape).IsValid() ? 1 : 0;
        out->reserved = 0;
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_optimal_box_ex(const void* handle, int32_t use_triangulation,
                                 double* out, DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr || out == nullptr) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        Bnd_Box box;
        box.SetGap(0.0);
        BRepBndLib::AddOptimal(*as_shape(handle), box,
                               use_triangulation != 0 ? Standard_True : Standard_False,
                               Standard_False);
        if (box.IsVoid()) {
            return kVoidBox;
        }
        const gp_Pnt minimum = box.CornerMin();
        const gp_Pnt maximum = box.CornerMax();
        if (!finite3(minimum.X(), minimum.Y(), minimum.Z()) ||
            !finite3(maximum.X(), maximum.Y(), maximum.Z())) {
            return kVoidBox;
        }
        out[0] = minimum.X();
        out[1] = minimum.Y();
        out[2] = minimum.Z();
        out[3] = maximum.X();
        out[4] = maximum.Y();
        out[5] = maximum.Z();
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_optimal_box(const void* handle, double* out, DawnCadError* error) noexcept {
    return impl_dawn_cad_optimal_box_ex(handle, 1, out, error);
}

// ---------------------------------------------------------------------------
// Profile faces and solids
// ---------------------------------------------------------------------------

int32_t impl_dawn_cad_polygon_face(const double* points, int32_t count, void** out,
                          DawnCadError* error) noexcept {
    clear_error(error);
    if (points == nullptr || out == nullptr || count < 3) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        BRepBuilderAPI_MakePolygon polygon;
        for (int32_t index = 0; index < count; ++index) {
            polygon.Add(gp_Pnt(points[index * 3], points[index * 3 + 1],
                               points[index * 3 + 2]));
        }
        polygon.Close();
        if (!polygon.IsDone()) {
            return kNotDone;
        }
        BRepBuilderAPI_MakeFace face(polygon.Wire());
        if (!face.IsDone()) {
            return kNullResult;
        }
        *out = new_shape(face.Face());
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_circle_face(double cx, double cy, double cz, double nx, double ny,
                         double nz, double radius, void** out,
                         DawnCadError* error) noexcept {
    clear_error(error);
    if (out == nullptr || !finite3(cx, cy, cz) || !finite3(nx, ny, nz) ||
        !std::isfinite(radius) || radius <= 0.0 ||
        (nx * nx + ny * ny + nz * nz) <= 0.0) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        const gp_Ax2 axis(gp_Pnt(cx, cy, cz), gp_Dir(nx, ny, nz));
        const gp_Circ circle(axis, radius);
        BRepBuilderAPI_MakeEdge edge(circle);
        if (!edge.IsDone()) {
            return kNotDone;
        }
        BRepBuilderAPI_MakeWire wire(edge.Edge());
        if (!wire.IsDone()) {
            return kNullResult;
        }
        BRepBuilderAPI_MakeFace face(wire.Wire());
        if (!face.IsDone()) {
            return kNoTriangles;
        }
        *out = new_shape(face.Face());
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_prism(const void* face, double dx, double dy, double dz, void** out,
                   DawnCadError* error) noexcept {
    clear_error(error);
    if (face == nullptr || out == nullptr || !finite3(dx, dy, dz)) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        BRepPrimAPI_MakePrism prism(*as_shape(face), gp_Vec(dx, dy, dz));
        if (!prism.IsDone()) {
            return kNotDone;
        }
        const TopoDS_Shape shape = prism.Shape();
        if (shape.IsNull()) {
            return kNullResult;
        }
        *out = new_shape(shape);
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_revolve_z(const void* face, double radians, void** out,
                       DawnCadError* error) noexcept {
    clear_error(error);
    if (face == nullptr || out == nullptr || !std::isfinite(radians) ||
        radians <= 0.0) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        const gp_Ax1 axis(gp_Pnt(0.0, 0.0, 0.0), gp_Dir(0.0, 0.0, 1.0));
        BRepPrimAPI_MakeRevol revolve(*as_shape(face), axis, radians, Standard_True);
        if (!revolve.IsDone()) {
            return kNotDone;
        }
        *out = new_shape(revolve.Shape());
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_revolve_y(const void* face, double radians, void** out,
                       DawnCadError* error) noexcept {
    clear_error(error);
    if (face == nullptr || out == nullptr || !std::isfinite(radians) ||
        radians <= 0.0) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        const gp_Ax1 axis(gp_Pnt(0.0, 0.0, 0.0), gp_Dir(0.0, 1.0, 0.0));
        BRepPrimAPI_MakeRevol revolve(*as_shape(face), axis, radians, Standard_True);
        if (!revolve.IsDone()) {
            return kNotDone;
        }
        *out = new_shape(revolve.Shape());
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_boolean_cut(const void* left, const void* right, void** out,
                         DawnCadError* error) noexcept {
    clear_error(error);
    if (left == nullptr || right == nullptr || out == nullptr) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    if (check_cancelled()) {
        set_error(error, kCancelled, "cancelled");
        return kCancelled;
    }
    try {
        Handle(DawnCadProgressIndicator) indicator = new DawnCadProgressIndicator();
        BRepAlgoAPI_Cut operation(*as_shape(left), *as_shape(right), indicator->Start());
        if (check_cancelled()) {
            set_error(error, kCancelled, "cancelled");
            return kCancelled;
        }
        if (!operation.IsDone()) {
            return kNotDone;
        }
        const TopoDS_Shape shape = operation.Shape();
        if (shape.IsNull()) {
            return kNullResult;
        }
        *out = new_shape(shape);
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_boolean_fuse(const void* left, const void* right, void** out,
                          DawnCadError* error) noexcept {
    clear_error(error);
    if (left == nullptr || right == nullptr || out == nullptr) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    if (check_cancelled()) {
        set_error(error, kCancelled, "cancelled");
        return kCancelled;
    }
    try {
        Handle(DawnCadProgressIndicator) indicator = new DawnCadProgressIndicator();
        BRepAlgoAPI_Fuse operation(*as_shape(left), *as_shape(right), indicator->Start());
        if (check_cancelled()) {
            set_error(error, kCancelled, "cancelled");
            return kCancelled;
        }
        if (!operation.IsDone()) {
            return kNotDone;
        }
        const TopoDS_Shape shape = operation.Shape();
        if (shape.IsNull()) {
            return kNullResult;
        }
        *out = new_shape(shape);
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_boolean_common(const void* left, const void* right, void** out,
                            DawnCadError* error) noexcept {
    clear_error(error);
    if (left == nullptr || right == nullptr || out == nullptr) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    if (check_cancelled()) {
        set_error(error, kCancelled, "cancelled");
        return kCancelled;
    }
    try {
        Handle(DawnCadProgressIndicator) indicator = new DawnCadProgressIndicator();
        BRepAlgoAPI_Common operation(*as_shape(left), *as_shape(right), indicator->Start());
        if (check_cancelled()) {
            set_error(error, kCancelled, "cancelled");
            return kCancelled;
        }
        if (!operation.IsDone()) {
            return kNotDone;
        }
        const TopoDS_Shape shape = operation.Shape();
        if (shape.IsNull()) {
            return kNullResult;
        }
        *out = new_shape(shape);
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

// Build a helical spine wire on a Z-axis cylinder starting at (radius, 0, z0)
// and rising by `height` with pitch `pitch` (right-handed).
bool build_helix_spine(double radius, double z0, double pitch, double height,
                       TopoDS_Wire& out_wire) {
    constexpr double kTwoPi = 6.28318530717958647692;
    const double turns = height / pitch;
    if (!std::isfinite(turns) || turns <= 0.0) {
        return false;
    }
    const gp_Ax3 axis(gp_Pnt(0.0, 0.0, z0), gp_Dir(0.0, 0.0, 1.0), gp_Dir(1.0, 0.0, 0.0));
    Handle(Geom_CylindricalSurface) cylinder = new Geom_CylindricalSurface(axis, radius);
    const gp_Pnt2d p_start(0.0, 0.0);
    const gp_Pnt2d p_end(kTwoPi * turns, height);
    Handle(Geom2d_TrimmedCurve) segment = GCE2d_MakeSegment(p_start, p_end).Value();
    BRepBuilderAPI_MakeEdge edge_builder(segment, cylinder);
    if (!edge_builder.IsDone()) {
        return false;
    }
    TopoDS_Edge edge = edge_builder.Edge();
    if (!BRepLib::BuildCurve3d(edge)) {
        return false;
    }
    BRepBuilderAPI_MakeWire wire_builder(edge);
    if (!wire_builder.IsDone()) {
        return false;
    }
    out_wire = wire_builder.Wire();
    return true;
}

int32_t sweep_helix_solid(const TopoDS_Wire& spine, const TopoDS_Wire& profile,
                          void** out, DawnCadError* error) noexcept {
    try {
        if (check_cancelled()) {
            set_error(error, kCancelled, "cancelled");
            return kCancelled;
        }
        Handle(DawnCadProgressIndicator) indicator = new DawnCadProgressIndicator();
        BRepOffsetAPI_MakePipeShell pipe(spine);
        // Keep the profile upright relative to +Z (matching FreeCAD PartDesign::AdditiveHelix).
        pipe.SetMode(gp_Dir(0.0, 0.0, 1.0));
        pipe.SetTransitionMode(BRepBuilderAPI_RightCorner);
        pipe.Add(profile, Standard_False, Standard_False);
        if (!pipe.IsReady()) {
            return kNotDone;
        }
        pipe.Build(indicator->Start());
        if (check_cancelled()) {
            set_error(error, kCancelled, "cancelled");
            return kCancelled;
        }
        if (!pipe.IsDone()) {
            return kNotDone;
        }
        if (!pipe.MakeSolid()) {
            return kNotDone;
        }
        const TopoDS_Shape result = pipe.Shape();
        if (result.IsNull()) {
            return kNullResult;
        }
        *out = new_shape(result);
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

// External rectangular thread helix matching adapters/freecad `_helix`:
//   radius = diameter / 2
//   depth  = max(1.0, diameter * 0.08)
//   tooth  = max(0.5, min(pitch * 0.45, length * 0.25))
//   profile on XZ from z = 0.5 to 0.5 + tooth, radially from radius to radius + depth
//   swept up Z by `length` with pitch `pitch`.
int32_t impl_dawn_cad_helix_thread(double diameter, double pitch, double length,
                                   void** out, DawnCadError* error) noexcept {
    clear_error(error);
    if (out == nullptr || !std::isfinite(diameter) || !std::isfinite(pitch) ||
        !std::isfinite(length) || diameter <= 0.0 || pitch <= 0.0 || length <= 0.0) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    if (check_cancelled()) {
        set_error(error, kCancelled, "cancelled");
        return kCancelled;
    }
    try {
        const double radius = diameter / 2.0;
        const double depth = std::max(1.0, diameter * 0.08);
        const double tooth = std::max(0.5, std::min(pitch * 0.45, length * 0.25));
        if (tooth >= pitch - 1e-4) {
            set_error(error, kInvalidArgument, "helix pitch must exceed tooth height");
            return kInvalidArgument;
        }
        TopoDS_Wire spine;
        if (!build_helix_spine(radius, 0.5, pitch, length, spine)) {
            return kNotDone;
        }
        BRepBuilderAPI_MakePolygon poly;
        poly.Add(gp_Pnt(radius, 0.0, 0.5));
        poly.Add(gp_Pnt(radius + depth, 0.0, 0.5));
        poly.Add(gp_Pnt(radius + depth, 0.0, 0.5 + tooth));
        poly.Add(gp_Pnt(radius, 0.0, 0.5 + tooth));
        poly.Close();
        if (!poly.IsDone()) {
            return kNotDone;
        }
        return sweep_helix_solid(spine, poly.Wire(), out, error);
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

// Round-wire helical coil spring matching adapters/freecad `_coil`:
//   wire circle of diameter `width` on XZ centred at (diameter/2, 0, width/2)
//   swept up Z by `length - width` with pitch `pitch`, spanning z = 0..length.
int32_t impl_dawn_cad_coil_spring(double diameter, double width, double pitch, double length,
                                  void** out, DawnCadError* error) noexcept {
    clear_error(error);
    if (out == nullptr || !std::isfinite(diameter) || !std::isfinite(width) ||
        !std::isfinite(pitch) || !std::isfinite(length) || diameter <= width ||
        width <= 0.0 || pitch <= width || length <= width) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    if (check_cancelled()) {
        set_error(error, kCancelled, "cancelled");
        return kCancelled;
    }
    try {
        const double coil_radius = diameter / 2.0;
        const double wire_radius = width / 2.0;
        const double sweep_height = length - width;
        TopoDS_Wire spine;
        if (!build_helix_spine(coil_radius, wire_radius, pitch, sweep_height, spine)) {
            return kNotDone;
        }
        const gp_Ax2 circle_axis(gp_Pnt(coil_radius, 0.0, wire_radius), gp_Dir(0.0, 1.0, 0.0));
        const gp_Circ wire_circle(circle_axis, wire_radius);
        BRepBuilderAPI_MakeEdge circle_edge(wire_circle);
        if (!circle_edge.IsDone()) {
            return kNotDone;
        }
        BRepBuilderAPI_MakeWire profile_wire(circle_edge.Edge());
        if (!profile_wire.IsDone()) {
            return kNotDone;
        }
        return sweep_helix_solid(spine, profile_wire.Wire(), out, error);
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_fillet_all_edges(const void* handle, double radius, void** out,
                                   DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr || out == nullptr || !std::isfinite(radius) || radius <= 0.0) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    if (check_cancelled()) {
        set_error(error, kCancelled, "cancelled");
        return kCancelled;
    }
    try {
        const TopoDS_Shape& source = *as_shape(handle);
        if (source.IsNull()) {
            set_error(error, kInvalidArgument, "null shape");
            return kInvalidArgument;
        }
        BRepFilletAPI_MakeFillet fillet(source);
        TopTools_IndexedMapOfShape edge_map;
        TopExp::MapShapes(source, TopAbs_EDGE, edge_map);
        int64_t edge_count = 0;
        for (int index = 1; index <= edge_map.Extent(); ++index) {
            const TopoDS_Edge edge = TopoDS::Edge(edge_map(index));
            if (BRep_Tool::Degenerated(edge)) {
                continue;
            }
            fillet.Add(radius, edge);
            ++edge_count;
        }
        if (edge_count == 0) {
            return kNotDone;
        }
        Handle(DawnCadProgressIndicator) indicator = new DawnCadProgressIndicator();
        fillet.Build(indicator->Start());
        if (check_cancelled()) {
            set_error(error, kCancelled, "cancelled");
            return kCancelled;
        }
        if (!fillet.IsDone()) {
            return kNotDone;
        }
        const TopoDS_Shape result = fillet.Shape();
        if (result.IsNull()) {
            return kNullResult;
        }
        *out = new_shape(result);
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_chamfer_all_edges(const void* handle, double distance, void** out,
                                        DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr || out == nullptr || !std::isfinite(distance) || distance <= 0.0) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    if (check_cancelled()) {
        set_error(error, kCancelled, "cancelled");
        return kCancelled;
    }
    try {
        const TopoDS_Shape& source = *as_shape(handle);
        if (source.IsNull()) {
            set_error(error, kInvalidArgument, "null shape");
            return kInvalidArgument;
        }
        BRepFilletAPI_MakeChamfer chamfer(source);
        TopTools_IndexedMapOfShape edge_map;
        TopExp::MapShapes(source, TopAbs_EDGE, edge_map);
        int64_t edge_count = 0;
        for (int index = 1; index <= edge_map.Extent(); ++index) {
            const TopoDS_Edge edge = TopoDS::Edge(edge_map(index));
            if (BRep_Tool::Degenerated(edge)) {
                continue;
            }
            chamfer.Add(distance, edge);
            ++edge_count;
        }
        if (edge_count == 0) {
            return kNotDone;
        }
        Handle(DawnCadProgressIndicator) indicator = new DawnCadProgressIndicator();
        chamfer.Build(indicator->Start());
        if (check_cancelled()) {
            set_error(error, kCancelled, "cancelled");
            return kCancelled;
        }
        if (!chamfer.IsDone()) {
            return kNotDone;
        }
        const TopoDS_Shape result = chamfer.Shape();
        if (result.IsNull()) {
            return kNullResult;
        }
        *out = new_shape(result);
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_compound(const void* const* shapes, size_t count, void** out,
                      DawnCadError* error) noexcept {
    clear_error(error);
    if (out == nullptr || (count > 0 && shapes == nullptr)) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        TopoDS_Compound compound;
        BRep_Builder builder;
        builder.MakeCompound(compound);
        for (size_t index = 0; index < count; ++index) {
            if (shapes[index] == nullptr) {
                set_error(error, kInvalidArgument, "arguments");
                return kInvalidArgument;
            }
            builder.Add(compound, *as_shape(shapes[index]));
        }
        *out = new_shape(compound);
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_translate(const void* handle, double dx, double dy, double dz,
                       void** out, DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr || out == nullptr || !finite3(dx, dy, dz)) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        gp_Trsf transform;
        transform.SetTranslation(gp_Vec(dx, dy, dz));
        BRepBuilderAPI_Transform builder(*as_shape(handle), transform, Standard_True);
        if (!builder.IsDone()) {
            return kNotDone;
        }
        *out = new_shape(builder.Shape());
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

// Rotate about the shape's own origin, first about X, then Y, then Z (degrees),
// then translate. The same order every Dawn CAD builder uses for a place step.
int32_t impl_dawn_cad_place(const void* handle, double dx, double dy, double dz,
                            double rx, double ry, double rz, void** out,
                            DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr || out == nullptr || !finite3(dx, dy, dz) ||
        !finite3(rx, ry, rz)) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        const double degree = 3.14159265358979323846 / 180.0;
        const gp_Pnt origin(0.0, 0.0, 0.0);
        gp_Trsf about_x;
        about_x.SetRotation(gp_Ax1(origin, gp_Dir(1.0, 0.0, 0.0)), rx * degree);
        gp_Trsf about_y;
        about_y.SetRotation(gp_Ax1(origin, gp_Dir(0.0, 1.0, 0.0)), ry * degree);
        gp_Trsf about_z;
        about_z.SetRotation(gp_Ax1(origin, gp_Dir(0.0, 0.0, 1.0)), rz * degree);
        gp_Trsf shift;
        shift.SetTranslation(gp_Vec(dx, dy, dz));
        // gp_Trsf composes right to left: X turns first, the shift last.
        gp_Trsf transform = shift * about_z * about_y * about_x;
        BRepBuilderAPI_Transform builder(*as_shape(handle), transform, Standard_True);
        if (!builder.IsDone()) {
            return kNotDone;
        }
        *out = new_shape(builder.Shape());
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

// ---------------------------------------------------------------------------
// Tessellation
// ---------------------------------------------------------------------------

void impl_dawn_cad_mesh_free(DawnCadMesh* mesh) noexcept {
    delete mesh;
}

int64_t impl_dawn_cad_mesh_vertex_count(const DawnCadMesh* mesh) noexcept {
    return mesh != nullptr ? static_cast<int64_t>(mesh->positions.size() / 3) : -1;
}

int64_t impl_dawn_cad_mesh_triangle_count(const DawnCadMesh* mesh) noexcept {
    return mesh != nullptr ? static_cast<int64_t>(mesh->indices.size() / 3) : -1;
}

int32_t impl_dawn_cad_mesh_copy(const DawnCadMesh* mesh, double* positions,
                       size_t positions_len, double* normals, size_t normals_len,
                       uint32_t* indices, size_t indices_len,
                       DawnCadError* error) noexcept {
    clear_error(error);
    if (mesh == nullptr || positions == nullptr || normals == nullptr ||
        indices == nullptr || positions_len < mesh->positions.size() ||
        normals_len < mesh->normals.size() || indices_len < mesh->indices.size()) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    if (!mesh->positions.empty()) {
        std::memcpy(positions, mesh->positions.data(),
                    mesh->positions.size() * sizeof(double));
    }
    if (!mesh->normals.empty()) {
        std::memcpy(normals, mesh->normals.data(),
                    mesh->normals.size() * sizeof(double));
    }
    if (!mesh->indices.empty()) {
        std::memcpy(indices, mesh->indices.data(),
                    mesh->indices.size() * sizeof(uint32_t));
    }
    return kOk;
}

// With `skip_untriangulated`, a face the mesher leaves without triangles is
// meshed again on its own at a finer setting, and left out of the display
// mesh (counted in `*skipped`) only if that also fails. Without it, such a
// face refuses the whole mesh.
DawnCadMesh* impl_dawn_cad_mesh_create(const void* handle, double deflection,
                           double angular_deflection, int32_t parallel,
                           int64_t max_vertices, int64_t max_triangles,
                           DawnCadError* error, int32_t skip_untriangulated = 0,
                           int64_t* skipped = nullptr) noexcept {
    clear_error(error);
    if (handle == nullptr || !std::isfinite(deflection) || deflection <= 0.0 ||
        !std::isfinite(angular_deflection) || angular_deflection <= 0.0 ||
        max_vertices < 0 || max_triangles < 0) {
        set_error(error, kInvalidArgument, "arguments");
        return nullptr;
    }
    try {
        if (check_cancelled()) {
            set_error(error, kCancelled, "cancelled");
            return nullptr;
        }
        const TopoDS_Shape& shape = *as_shape(handle);
        Handle(DawnCadProgressIndicator) indicator = new DawnCadProgressIndicator();
        IMeshTools_Parameters mesh_params;
        mesh_params.Deflection = deflection;
        mesh_params.Angle = angular_deflection;
        mesh_params.Relative = Standard_False;
        mesh_params.InParallel = (parallel != 0) ? Standard_True : Standard_False;
        BRepMesh_IncrementalMesh mesher(shape, mesh_params, indicator->Start());
        if (check_cancelled()) {
            set_error(error, kCancelled, "cancelled");
            return nullptr;
        }
        if (!mesher.IsDone()) {
            set_error(error, kNotDone, "not done");
            return nullptr;
        }

        // RAII: every early return and every exception path below releases the
        // partially built mesh; ownership only leaves this function on success.
        std::unique_ptr<DawnCadMesh> mesh(new DawnCadMesh());
        TopLoc_Location location;
        TopExp_Explorer explorer(shape, TopAbs_FACE);
        while (explorer.More()) {
            const TopoDS_Face face = TopoDS::Face(explorer.Current());
            Handle(Poly_Triangulation) triangulation = BRep_Tool::Triangulation(face, location);
            if (triangulation.IsNull() && skip_untriangulated != 0) {
                BRepMesh_IncrementalMesh retry(face, deflection * 0.25, Standard_False,
                                               angular_deflection * 0.5, Standard_False);
                triangulation = BRep_Tool::Triangulation(face, location);
                if (triangulation.IsNull() || triangulation->NbTriangles() == 0) {
                    if (skipped != nullptr) {
                        ++*skipped;
                    }
                    explorer.Next();
                    continue;
                }
            }
            if (triangulation.IsNull()) {
                set_error(error, kNullResult, "no triangulation");
                return nullptr;
            }
            if (!triangulation->HasNormals()) {
                try {
                    triangulation->ComputeNormals();
                } catch (const Standard_Failure& failure) {
                    set_error(error, kNormalsFailed, exception_class(failure));
                    return nullptr;
                } catch (const std::exception&) {
                    set_error(error, kNormalsFailed, "std::exception");
                    return nullptr;
                } catch (...) {
                    set_error(error, kNormalsFailed, "unknown");
                    return nullptr;
                }
            }

            const int64_t node_count = triangulation->NbNodes();
            const int64_t triangle_count = triangulation->NbTriangles();
            const int64_t current_vertices =
                static_cast<int64_t>(mesh->positions.size() / 3);
            const int64_t current_triangles =
                static_cast<int64_t>(mesh->indices.size() / 3);
            if (current_vertices + node_count > max_vertices) {
                set_error(error, kOverVertexBudget, "vertex budget");
                return nullptr;
            }
            if (current_triangles + triangle_count > max_triangles) {
                set_error(error, kOverTriangleBudget, "triangle budget");
                return nullptr;
            }

            const gp_Trsf transform = location.Transformation();
            const bool reversed = face.Orientation() == TopAbs_REVERSED;
            const uint32_t offset = static_cast<uint32_t>(current_vertices);
            for (int64_t node = 1; node <= node_count; ++node) {
                const gp_Pnt point = triangulation->Node(static_cast<int>(node)).Transformed(transform);
                mesh->positions.push_back(point.X());
                mesh->positions.push_back(point.Y());
                mesh->positions.push_back(point.Z());

                const gp_Dir normal = triangulation->Normal(static_cast<int>(node));
                double nx = normal.X();
                double ny = normal.Y();
                double nz = normal.Z();
                if (reversed) {
                    nx = -nx;
                    ny = -ny;
                    nz = -nz;
                }
                const double magnitude = std::sqrt(nx * nx + ny * ny + nz * nz);
                if (magnitude > 0.0) {
                    nx /= magnitude;
                    ny /= magnitude;
                    nz /= magnitude;
                }
                mesh->normals.push_back(nx);
                mesh->normals.push_back(ny);
                mesh->normals.push_back(nz);
            }

            for (int64_t triangle = 1; triangle <= triangle_count; ++triangle) {
                int first = 0;
                int second = 0;
                int third = 0;
                triangulation->Triangle(static_cast<int>(triangle)).Get(first, second, third);
                if (reversed) {
                    const int swap = second;
                    second = third;
                    third = swap;
                }
                mesh->indices.push_back(offset + static_cast<uint32_t>(first - 1));
                mesh->indices.push_back(offset + static_cast<uint32_t>(second - 1));
                mesh->indices.push_back(offset + static_cast<uint32_t>(third - 1));
            }
            explorer.Next();
        }

        if (mesh->indices.empty()) {
            set_error(error, kNoTriangles, "no triangles");
            return nullptr;
        }
        return mesh.release();
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return nullptr;
    } catch (const std::exception&) {
        set_exception(error);
        return nullptr;
    } catch (...) {
        set_exception(error);
        return nullptr;
    }
}

// ---------------------------------------------------------------------------
// STEP in-memory I/O
// ---------------------------------------------------------------------------

void impl_dawn_cad_buffer_free(DawnCadBuffer* buffer) noexcept {
    delete buffer;
}

int64_t impl_dawn_cad_buffer_size(const DawnCadBuffer* buffer) noexcept {
    return buffer != nullptr ? static_cast<int64_t>(buffer->data.size()) : -1;
}

int32_t impl_dawn_cad_buffer_copy(const DawnCadBuffer* buffer, uint8_t* destination,
                         size_t capacity, DawnCadError* error) noexcept {
    clear_error(error);
    if (buffer == nullptr || destination == nullptr ||
        capacity < buffer->data.size()) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    if (!buffer->data.empty()) {
        std::memcpy(destination, buffer->data.data(), buffer->data.size());
    }
    return kOk;
}

DawnCadBuffer* impl_dawn_cad_step_export(const void* handle, DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr) {
        set_error(error, kInvalidArgument, "arguments");
        return nullptr;
    }
    try {
        if (!STEPControl_Controller::Init()) {
            set_error(error, kInvalidArgument, "step controller");
            return nullptr;
        }
        if (!Interface_Static::SetCVal("write.step.unit", "MM")) {
            set_error(error, kInvalidArgument, "write.step.unit");
            return nullptr;
        }
        STEPControl_Writer writer;
        const IFSelect_ReturnStatus transfer =
            writer.Transfer(*as_shape(handle), STEPControl_AsIs);
        if (transfer != IFSelect_RetDone) {
            set_error(error, kNotDone, "transfer");
            return nullptr;
        }
        std::ostringstream stream;
        const IFSelect_ReturnStatus written = writer.WriteStream(stream);
        if (written != IFSelect_RetDone) {
            set_error(error, kNullResult, "write");
            return nullptr;
        }
        // RAII: a throwing std::string assignment releases the buffer.
        std::unique_ptr<DawnCadBuffer> buffer(new DawnCadBuffer());
        buffer->data = stream.str();
        return buffer.release();
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return nullptr;
    } catch (const std::exception&) {
        set_exception(error);
        return nullptr;
    } catch (...) {
        set_exception(error);
        return nullptr;
    }
}

DawnCadBuffer* impl_dawn_cad_step_export_named(const char* const* names,
        const void* const* shapes, size_t count, DawnCadError* error) noexcept {
    clear_error(error);
    if (names == nullptr || shapes == nullptr || count == 0) {
        set_error(error, kInvalidArgument, "arguments");
        return nullptr;
    }
    try {
        if (!STEPControl_Controller::Init() ||
            !Interface_Static::SetCVal("write.step.unit", "MM")) {
            set_error(error, kInvalidArgument, "write.step.unit");
            return nullptr;
        }
        Handle(XCAFApp_Application) app = XCAFApp_Application::GetApplication();
        Handle(TDocStd_Document) document;
        app->NewDocument("MDTV-XCAF", document);
        // The application retains open documents, even when a kernel call throws.
        struct DocumentGuard {
            Handle(XCAFApp_Application) app;
            Handle(TDocStd_Document) doc;
            ~DocumentGuard() noexcept {
                try { app->Close(doc); } catch (...) {}
            }
        } guard{app, document};
        Handle(XCAFDoc_ShapeTool) tool = XCAFDoc_DocumentTool::ShapeTool(document->Main());
        for (size_t i = 0; i < count; ++i) {
            if (names[i] == nullptr || shapes[i] == nullptr) {
                set_error(error, kInvalidArgument, "arguments");
                return nullptr;
            }
            TDF_Label label = tool->AddShape(*as_shape(shapes[i]), false);
            TDataStd_Name::Set(label, TCollection_ExtendedString(names[i], true));
        }
        STEPCAFControl_Writer writer;
        writer.SetNameMode(true);
        if (!writer.Transfer(document, STEPControl_AsIs)) {
            set_error(error, kNotDone, "transfer");
            return nullptr;
        }
        std::ostringstream stream;
        const IFSelect_ReturnStatus written = writer.WriteStream(stream);
        if (written != IFSelect_RetDone) {
            set_error(error, kNullResult, "write");
            return nullptr;
        }
        std::unique_ptr<DawnCadBuffer> buffer(new DawnCadBuffer());
        buffer->data = stream.str();
        return buffer.release();
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return nullptr;
    } catch (const std::exception&) {
        set_exception(error);
        return nullptr;
    } catch (...) {
        set_exception(error);
        return nullptr;
    }
}

void* impl_dawn_cad_step_import(const uint8_t* data, size_t length,
                       DawnCadError* error) noexcept {
    clear_error(error);
    if (data == nullptr || length == 0) {
        set_error(error, kInvalidArgument, "arguments");
        return nullptr;
    }
    try {
        if (!STEPControl_Controller::Init()) {
            set_error(error, kInvalidArgument, "step controller");
            return nullptr;
        }
        if (!Interface_Static::SetCVal("xstep.cascade.unit", "MM")) {
            set_error(error, kInvalidArgument, "xstep.cascade.unit");
            return nullptr;
        }
        const std::string text(reinterpret_cast<const char*>(data), length);
        std::istringstream stream(text);
        STEPControl_Reader reader;
        const IFSelect_ReturnStatus read =
            reader.ReadStream("dawncad.step", stream);
        if (read != IFSelect_RetDone) {
            set_error(error, kNotDone, "read");
            return nullptr;
        }
        const int roots = reader.NbRootsForTransfer();
        if (roots <= 0) {
            set_error(error, kNullResult, "no roots");
            return nullptr;
        }
        const int transferred = reader.TransferRoots();
        if (transferred < 1) {
            set_error(error, kNoTriangles, "no shapes");
            return nullptr;
        }
        const TopoDS_Shape shape = reader.OneShape();
        if (shape.IsNull()) {
            set_error(error, kVoidBox, "null shape");
            return nullptr;
        }
        return new_shape(shape);
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return nullptr;
    } catch (const std::exception&) {
        set_exception(error);
        return nullptr;
    } catch (...) {
        set_exception(error);
        return nullptr;
    }
}

// ---------------------------------------------------------------------------
// Hidden-line drawing and section geometry
// ---------------------------------------------------------------------------

bool finite_cad_direction(const double* values) {
    return values != nullptr && finite3(values[0], values[1], values[2]) &&
           (values[0] * values[0] + values[1] * values[1] + values[2] * values[2]) > 0.0;
}

void append_edges(const TopoDS_Shape& compound, std::vector<TopoDS_Edge>& edges) {
    if (compound.IsNull()) {
        return;
    }
    TopExp_Explorer explorer(compound, TopAbs_EDGE);
    while (explorer.More()) {
        edges.push_back(TopoDS::Edge(explorer.Current()));
        explorer.Next();
    }
}

// Sample one edge into view-plane millimetres. The first and last samples are
// pinned to the exact end points of the curve (the point caps); a closed curve
// repeats its first point at the end. A curve that collapsed to a point yields
// a one-point polyline instead of being dropped.
DawnCadPolyline discretise_edge(const TopoDS_Edge& edge, const PlaneProjection& projection,
                             double chord_tolerance) {
    DawnCadPolyline polyline;
    BRepAdaptor_Curve adaptor(edge);
    double first = adaptor.FirstParameter();
    double last = adaptor.LastParameter();
    if (last < first) {
        std::swap(first, last);
    }
    if (last - first <= kGeometryEpsilon) {
        double u = 0.0;
        double v = 0.0;
        project_point(projection, adaptor.Value(first), u, v);
        polyline.coordinates.push_back(u);
        polyline.coordinates.push_back(v);
        return polyline;
    }

    GCPnts_QuasiUniformDeflection sampler;
    sampler.Initialize(adaptor, chord_tolerance, first, last);
    const int count = sampler.NbPoints();
    if (count < 2) {
        double u = 0.0;
        double v = 0.0;
        project_point(projection, adaptor.Value(first), u, v);
        polyline.coordinates.push_back(u);
        polyline.coordinates.push_back(v);
        project_point(projection, adaptor.Value(last), u, v);
        polyline.coordinates.push_back(u);
        polyline.coordinates.push_back(v);
        return polyline;
    }

    for (int index = 1; index <= count; ++index) {
        double u = 0.0;
        double v = 0.0;
        project_point(projection, adaptor.Value(sampler.Parameter(index)), u, v);
        polyline.coordinates.push_back(u);
        polyline.coordinates.push_back(v);
    }
    const std::size_t size = polyline.coordinates.size();
    double start_u = 0.0;
    double start_v = 0.0;
    double end_u = 0.0;
    double end_v = 0.0;
    project_point(projection, adaptor.Value(first), start_u, start_v);
    project_point(projection, adaptor.Value(last), end_u, end_v);
    polyline.coordinates[0] = start_u;
    polyline.coordinates[1] = start_v;
    polyline.coordinates[size - 2] = end_u;
    polyline.coordinates[size - 1] = end_v;
    polyline.closed = adaptor.IsClosed() != 0;
    if (polyline.closed &&
        std::hypot(polyline.coordinates[size - 2] - start_u,
                   polyline.coordinates[size - 1] - start_v) > kGeometryEpsilon) {
        polyline.coordinates.push_back(start_u);
        polyline.coordinates.push_back(start_v);
    }
    return polyline;
}

std::vector<DawnCadPolyline> polylines_of(const std::vector<TopoDS_Edge>& edges,
                                       const PlaneProjection& projection,
                                       double chord_tolerance) {
    std::vector<DawnCadPolyline> polylines;
    polylines.reserve(edges.size());
    for (const TopoDS_Edge& edge : edges) {
        polylines.push_back(discretise_edge(edge, projection, chord_tolerance));
    }
    return polylines;
}

// The exact length of the edges of a wire, measured by the kernel.
double wire_length(const TopoDS_Wire& wire) {
    double total = 0.0;
    BRepTools_WireExplorer explorer(wire);
    while (explorer.More()) {
        GProp_GProps properties;
        BRepGProp::LinearProperties(explorer.Current(), properties, Standard_False,
                                    Standard_False);
        total += std::abs(properties.Mass());
        explorer.Next();
    }
    return total;
}

// True when the wire walks its boundary once. A point that starts two edges
// means the wire touches itself, so the face the kernel builds from it is not
// the region the wire bounds.
bool wire_is_simple(const TopoDS_Wire& wire) {
    std::vector<std::tuple<double, double, double>> starts;
    BRepTools_WireExplorer explorer(wire);
    while (explorer.More()) {
        const TopoDS_Edge& edge = explorer.Current();
        TopoDS_Vertex vertex;
        if (edge.Orientation() == TopAbs_REVERSED) {
            vertex = TopExp::LastVertex(edge, Standard_False);
        } else {
            vertex = TopExp::FirstVertex(edge, Standard_False);
        }
        if (vertex.IsNull()) {
            return false;
        }
        const gp_Pnt point = BRep_Tool::Pnt(vertex);
        if (!std::isfinite(point.X()) || !std::isfinite(point.Y()) ||
            !std::isfinite(point.Z())) {
            // Sorting non-finite coordinates would violate the strict weak
            // ordering; a non-finite vertex is never a simple loop.
            return false;
        }
        starts.emplace_back(point.X(), point.Y(), point.Z());
        explorer.Next();
    }
    std::sort(starts.begin(), starts.end());
    for (std::size_t index = 1; index < starts.size(); ++index) {
        const auto& first = starts[index - 1];
        const auto& second = starts[index];
        if (std::abs(std::get<0>(first) - std::get<0>(second)) <= kGeometryEpsilon &&
            std::abs(std::get<1>(first) - std::get<1>(second)) <= kGeometryEpsilon &&
            std::abs(std::get<2>(first) - std::get<2>(second)) <= kGeometryEpsilon) {
            return false;
        }
    }
    return true;
}

std::vector<double> wire_points(const TopoDS_Wire& wire,
                                const PlaneProjection& projection, double chord_tolerance) {
    std::vector<double> points;
    BRepTools_WireExplorer explorer(wire);
    while (explorer.More()) {
        const DawnCadPolyline polyline =
            discretise_edge(explorer.Current(), projection, chord_tolerance);
        std::vector<double> segment = polyline.coordinates;
        if (explorer.Orientation() == TopAbs_REVERSED) {
            std::vector<double> reversed;
            reversed.reserve(segment.size());
            for (std::size_t index = segment.size(); index >= 2; index -= 2) {
                reversed.push_back(segment[index - 2]);
                reversed.push_back(segment[index - 1]);
            }
            segment.swap(reversed);
        }
        if (!points.empty() && !segment.empty() &&
            std::hypot(points[points.size() - 2] - segment[0],
                       points[points.size() - 1] - segment[1]) <= kGeometryEpsilon) {
            segment.erase(segment.begin(), segment.begin() + 2);
        }
        points.insert(points.end(), segment.begin(), segment.end());
        explorer.Next();
    }
    if (points.size() >= 4 &&
        std::hypot(points[0] - points[points.size() - 2],
                   points[1] - points[points.size() - 1]) <= kGeometryEpsilon) {
        points.resize(points.size() - 2);
    }
    return points;
}

// Measure the exact planar face of a simple wire. Returns false when the
// kernel cannot build the face or the area is not a finite positive number.
bool measured_face_area(const TopoDS_Wire& wire, double& area) {
    BRepBuilderAPI_MakeFace builder(wire, Standard_True);
    if (!builder.IsDone()) {
        return false;
    }
    const TopoDS_Face face = builder.Face();
    if (face.IsNull()) {
        return false;
    }
    GProp_GProps properties;
    BRepGProp::SurfaceProperties(face, properties, Standard_False, Standard_False);
    const double value = std::abs(properties.Mass());
    if (!std::isfinite(value) || value <= 0.0) {
        return false;
    }
    area = value;
    return true;
}

TopoDS_Wire oriented_hole(const TopoDS_Wire& wire, const TopoDS_Wire& outer) {
    if (wire.Orientation() == outer.Orientation()) {
        return TopoDS::Wire(wire.Reversed());
    }
    return wire;
}

int32_t impl_dawn_cad_hlr_views(const void* handle, const double* direction, const double* u_axis,
                            double tolerance, void** out, DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr || out == nullptr || !finite_cad_direction(direction) ||
        !finite_cad_direction(u_axis) || !std::isfinite(tolerance) || tolerance <= 0.0) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        const gp_Ax2 axis(gp_Pnt(0.0, 0.0, 0.0),
                          gp_Dir(direction[0], direction[1], direction[2]),
                          gp_Dir(u_axis[0], u_axis[1], u_axis[2]));
        Handle(HLRBRep_Algo) algorithm = new HLRBRep_Algo();
        algorithm->Add(*as_shape(handle));
        const HLRAlgo_Projector projector(axis);
        algorithm->Projector(projector);
        algorithm->Update();
        algorithm->Hide();
        HLRBRep_HLRToShape shapes(algorithm);

        std::vector<TopoDS_Edge> visible_edges;
        append_edges(shapes.VCompound(), visible_edges);
        append_edges(shapes.OutLineVCompound(), visible_edges);
        std::vector<TopoDS_Edge> hidden_edges;
        append_edges(shapes.HCompound(), hidden_edges);
        append_edges(shapes.OutLineHCompound(), hidden_edges);

        // HLRToShape returns its edges in the local frame of the projection
        // plane, so the first two coordinates already are view millimetres.
        const PlaneProjection local{{1.0, 0.0, 0.0}, {0.0, 1.0, 0.0}};
        std::unique_ptr<DawnCadDrawing> drawing(new DawnCadDrawing());
        drawing->visible = polylines_of(visible_edges, local, tolerance);
        drawing->hidden = polylines_of(hidden_edges, local, tolerance);
        *out = drawing.release();
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

const std::vector<DawnCadPolyline>* drawing_lines(const void* drawing, int32_t hidden) {
    if (drawing == nullptr) {
        return nullptr;
    }
    const DawnCadDrawing& value = *static_cast<const DawnCadDrawing*>(drawing);
    return hidden != 0 ? &value.hidden : &value.visible;
}

void impl_dawn_cad_drawing_free(void* drawing) noexcept {
    delete static_cast<DawnCadDrawing*>(drawing);
}

int64_t impl_dawn_cad_drawing_line_count(const void* drawing, int32_t hidden) noexcept {
    const std::vector<DawnCadPolyline>* lines = drawing_lines(drawing, hidden);
    return lines != nullptr ? static_cast<int64_t>(lines->size()) : -1;
}

int64_t impl_dawn_cad_drawing_point_count(const void* drawing, int32_t hidden,
                                      int64_t line) noexcept {
    const std::vector<DawnCadPolyline>* lines = drawing_lines(drawing, hidden);
    if (lines == nullptr || line < 0 || static_cast<std::size_t>(line) >= lines->size()) {
        return -1;
    }
    return static_cast<int64_t>((*lines)[static_cast<std::size_t>(line)].coordinates.size() / 2);
}

int32_t impl_dawn_cad_drawing_is_closed(const void* drawing, int32_t hidden,
                                    int64_t line) noexcept {
    const std::vector<DawnCadPolyline>* lines = drawing_lines(drawing, hidden);
    if (lines == nullptr || line < 0 || static_cast<std::size_t>(line) >= lines->size()) {
        return -1;
    }
    return (*lines)[static_cast<std::size_t>(line)].closed ? 1 : 0;
}

int32_t impl_dawn_cad_drawing_copy_points(const void* drawing, int32_t hidden, int64_t line,
                                      double* destination, size_t capacity,
                                      DawnCadError* error) noexcept {
    clear_error(error);
    const std::vector<DawnCadPolyline>* lines = drawing_lines(drawing, hidden);
    if (lines == nullptr || line < 0 || destination == nullptr ||
        static_cast<std::size_t>(line) >= lines->size()) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    const std::vector<double>& coordinates = (*lines)[static_cast<std::size_t>(line)].coordinates;
    if (capacity < coordinates.size()) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    if (!coordinates.empty()) {
        std::memcpy(destination, coordinates.data(), coordinates.size() * sizeof(double));
    }
    return kOk;
}

int32_t impl_dawn_cad_shape_y_midpoint(const void* handle, double* out,
                                   DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr || out == nullptr) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        Bnd_Box box;
        BRepBndLib::AddOptimal(*as_shape(handle), box, Standard_True, Standard_False);
        if (!box.HasFinitePart()) {
            return kVoidBox;
        }
        const gp_Pnt minimum = box.CornerMin();
        const gp_Pnt maximum = box.CornerMax();
        if (!std::isfinite(minimum.Y()) || !std::isfinite(maximum.Y())) {
            return kVoidBox;
        }
        *out = (minimum.Y() + maximum.Y()) / 2.0;
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

int32_t impl_dawn_cad_section_create(const void* handle, const double* normal, double offset,
                                 const double* u_axis, const double* v_axis, double tolerance,
                                 void** out, DawnCadError* error) noexcept {
    clear_error(error);
    if (handle == nullptr || out == nullptr || !finite_cad_direction(normal) ||
        !finite_cad_direction(u_axis) || !finite_cad_direction(v_axis) ||
        !std::isfinite(offset) || !std::isfinite(tolerance) || tolerance <= 0.0) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        const gp_Pnt origin(normal[0] * offset, normal[1] * offset, normal[2] * offset);
        const gp_Pln plane(origin, gp_Dir(normal[0], normal[1], normal[2]));
        BRepAlgoAPI_Section operation(*as_shape(handle), plane);
        operation.Build();
        if (!operation.IsDone()) {
            set_error(error, kNotDone, "not done");
            return kNotDone;
        }

        std::vector<TopoDS_Edge> edges;
        append_edges(operation.Shape(), edges);
        std::unique_ptr<DawnCadSection> section(new DawnCadSection());
        if (edges.empty()) {
            *out = section.release();
            return kOk;
        }

        Handle(TopTools_HSequenceOfShape) sequence = new TopTools_HSequenceOfShape();
        for (const TopoDS_Edge& edge : edges) {
            sequence->Append(edge);
        }
        Handle(TopTools_HSequenceOfShape) wires = new TopTools_HSequenceOfShape();
        ShapeAnalysis_FreeBounds::ConnectEdgesToWires(sequence, kSectionWireTolerance,
                                                      Standard_False, wires);

        const PlaneProjection projection{
            {u_axis[0], u_axis[1], u_axis[2]},
            {v_axis[0], v_axis[1], v_axis[2]},
        };
        for (int index = 1; index <= wires->Size(); ++index) {
            DawnCadLoop loop;
            loop.wire = TopoDS::Wire(wires->Value(index));
            loop.coordinates = wire_points(loop.wire, projection, tolerance);
            if (loop.coordinates.size() < 6) {
                // A loop needs at least three plane points to enclose an area.
                continue;
            }
            loop.length = wire_length(loop.wire);
            loop.simple = wire_is_simple(loop.wire);
            if (loop.simple) {
                loop.area_measured = measured_face_area(loop.wire, loop.area);
            }
            section->loops.push_back(std::move(loop));
        }
        *out = section.release();
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

void impl_dawn_cad_section_free(void* section) noexcept {
    delete static_cast<DawnCadSection*>(section);
}

const DawnCadLoop* section_loop(const void* section, int64_t index) {
    if (section == nullptr || index < 0) {
        return nullptr;
    }
    const DawnCadSection& value = *static_cast<const DawnCadSection*>(section);
    if (static_cast<std::size_t>(index) >= value.loops.size()) {
        return nullptr;
    }
    return &value.loops[static_cast<std::size_t>(index)];
}

int64_t impl_dawn_cad_section_loop_count(const void* section) noexcept {
    if (section == nullptr) {
        return -1;
    }
    return static_cast<int64_t>(static_cast<const DawnCadSection*>(section)->loops.size());
}

int32_t impl_dawn_cad_section_loop_info(const void* section, int64_t index,
                                    DawnCadSectionLoopInfo* out, DawnCadError* error) noexcept {
    clear_error(error);
    const DawnCadLoop* loop = section_loop(section, index);
    if (loop == nullptr || out == nullptr) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    out->point_count = static_cast<int64_t>(loop->coordinates.size() / 2);
    out->length = loop->length;
    out->area = loop->area;
    out->area_measured = loop->area_measured ? 1 : 0;
    out->simple = loop->simple ? 1 : 0;
    out->reserved = 0;
    return kOk;
}

int32_t impl_dawn_cad_section_loop_copy_points(const void* section, int64_t index,
                                           double* destination, size_t capacity,
                                           DawnCadError* error) noexcept {
    clear_error(error);
    const DawnCadLoop* loop = section_loop(section, index);
    if (loop == nullptr || destination == nullptr ||
        capacity < loop->coordinates.size()) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    if (!loop->coordinates.empty()) {
        std::memcpy(destination, loop->coordinates.data(),
                    loop->coordinates.size() * sizeof(double));
    }
    return kOk;
}

int32_t impl_dawn_cad_section_net_area(const void* section, int64_t outer,
                                   const int64_t* holes, size_t hole_count, double* out,
                                   DawnCadError* error) noexcept {
    clear_error(error);
    const DawnCadLoop* region = section_loop(section, outer);
    if (region == nullptr || out == nullptr || (hole_count > 0 && holes == nullptr)) {
        set_error(error, kInvalidArgument, "arguments");
        return kInvalidArgument;
    }
    try {
        BRepBuilderAPI_MakeFace builder(region->wire, Standard_True);
        if (!builder.IsDone()) {
            return kNotDone;
        }
        for (size_t index = 0; index < hole_count; ++index) {
            const DawnCadLoop* hole = section_loop(section, holes[index]);
            if (hole == nullptr) {
                set_error(error, kInvalidArgument, "arguments");
                return kInvalidArgument;
            }
            builder.Add(oriented_hole(hole->wire, region->wire));
        }
        const TopoDS_Face face = builder.Face();
        if (face.IsNull()) {
            return kNotDone;
        }
        GProp_GProps properties;
        BRepGProp::SurfaceProperties(face, properties, Standard_False, Standard_False);
        const double area = std::abs(properties.Mass());
        if (!std::isfinite(area) || area <= 0.0) {
            return kNotDone;
        }
        *out = area;
        return kOk;
    } catch (const Standard_Failure& failure) {
        set_error(error, kException, exception_class(failure));
        return kException;
    } catch (const std::exception&) {
        set_exception(error);
        return kException;
    } catch (...) {
        set_exception(error);
        return kException;
    }
}

}  // namespace

extern "C" {

const char* dawn_cad_occt_version(void) noexcept { return impl_dawn_cad_occt_version(); }

void dawn_cad_set_cancel_callback(DawnCadCancelCallback callback, void* context) noexcept {
    impl_dawn_cad_set_cancel_callback(callback, context);
}

int32_t dawn_cad_helix_thread(double diameter, double pitch, double length, void** out,
                              DawnCadError* error) noexcept {
    return impl_dawn_cad_helix_thread(diameter, pitch, length, out, error);
}

int32_t dawn_cad_coil_spring(double diameter, double width, double pitch, double length,
                             void** out, DawnCadError* error) noexcept {
    return impl_dawn_cad_coil_spring(diameter, width, pitch, length, out, error);
}

void* dawn_cad_shape_new_null(DawnCadError* error) noexcept {
    return impl_dawn_cad_shape_new_null(error);
}
void* dawn_cad_shape_copy(const void* handle, DawnCadError* error) noexcept {
    return impl_dawn_cad_shape_copy(handle, error);
}
void dawn_cad_shape_free(void* handle) noexcept { impl_dawn_cad_shape_free(handle); }
int32_t dawn_cad_shape_is_null(const void* handle) noexcept {
    return impl_dawn_cad_shape_is_null(handle);
}
int64_t dawn_cad_shape_solid_count(const void* handle, DawnCadError* error) noexcept {
    return impl_dawn_cad_shape_solid_count(handle, error);
}
int32_t dawn_cad_shape_is_valid(const void* handle, int32_t* out,
                            DawnCadError* error) noexcept {
    return impl_dawn_cad_shape_is_valid(handle, out, error);
}
int32_t dawn_cad_shape_publish_state(const void* handle, DawnCadPublishState* out,
                                 DawnCadError* error) noexcept {
    return impl_dawn_cad_shape_publish_state(handle, out, error);
}
int32_t dawn_cad_shape_topology(const void* handle, DawnCadTopology* out,
                            DawnCadError* error) noexcept {
    return impl_dawn_cad_shape_topology(handle, out, error);
}
int32_t dawn_cad_shape_volume(const void* handle, double* out,
                          DawnCadError* error) noexcept {
    return impl_dawn_cad_shape_volume(handle, out, error);
}
int32_t dawn_cad_shape_distance(const void* left, const void* right, double* out, DawnCadError* error) noexcept {
    return impl_dawn_cad_shape_distance(left, right, out, error);
}
int32_t dawn_cad_feature_at(const void* handle, double x, double y, double z, DawnCadFeatureMeasurement* out, DawnCadError* error) noexcept {
    return impl_dawn_cad_feature_at(handle, x, y, z, out, error);
}
int32_t dawn_cad_cylinders(const void* handle, double threshold, DawnCadCylinderSummary* out, DawnCadError* error) noexcept {
    return impl_dawn_cad_cylinders(handle, threshold, out, error);
}
int32_t dawn_cad_extract_step_datums(const void* handle, DawnCadStepDatums* out,
                                     DawnCadError* error) noexcept {
    return impl_dawn_cad_extract_step_datums(handle, out, error);
}
int32_t dawn_cad_shape_measure(const void* handle, DawnCadMeasurement* out,
                           DawnCadError* error) noexcept {
    return impl_dawn_cad_shape_measure(handle, out, error);
}
int32_t dawn_cad_optimal_box(const void* handle, double* out,
                         DawnCadError* error) noexcept {
    return impl_dawn_cad_optimal_box(handle, out, error);
}
int32_t dawn_cad_optimal_box_ex(const void* handle, int32_t use_triangulation,
                            double* out, DawnCadError* error) noexcept {
    return impl_dawn_cad_optimal_box_ex(handle, use_triangulation, out, error);
}
int32_t dawn_cad_polygon_face(const double* points, int32_t count, void** out,
                          DawnCadError* error) noexcept {
    return impl_dawn_cad_polygon_face(points, count, out, error);
}
int32_t dawn_cad_circle_face(double cx, double cy, double cz, double nx, double ny,
                         double nz, double radius, void** out,
                         DawnCadError* error) noexcept {
    return impl_dawn_cad_circle_face(cx, cy, cz, nx, ny, nz, radius, out, error);
}
int32_t dawn_cad_prism(const void* face, double dx, double dy, double dz, void** out,
                   DawnCadError* error) noexcept {
    return impl_dawn_cad_prism(face, dx, dy, dz, out, error);
}
int32_t dawn_cad_revolve_y(const void* face, double radians, void** out,
                       DawnCadError* error) noexcept {
    return impl_dawn_cad_revolve_y(face, radians, out, error);
}
int32_t dawn_cad_revolve_z(const void* face, double radians, void** out,
                       DawnCadError* error) noexcept {
    return impl_dawn_cad_revolve_z(face, radians, out, error);
}
int32_t dawn_cad_boolean_cut(const void* left, const void* right, void** out,
                         DawnCadError* error) noexcept {
    return impl_dawn_cad_boolean_cut(left, right, out, error);
}
int32_t dawn_cad_boolean_fuse(const void* left, const void* right, void** out,
                          DawnCadError* error) noexcept {
    return impl_dawn_cad_boolean_fuse(left, right, out, error);
}
int32_t dawn_cad_boolean_common(const void* left, const void* right, void** out,
                            DawnCadError* error) noexcept {
    return impl_dawn_cad_boolean_common(left, right, out, error);
}
int32_t dawn_cad_fillet_all_edges(const void* handle, double radius, void** out,
                              DawnCadError* error) noexcept {
    return impl_dawn_cad_fillet_all_edges(handle, radius, out, error);
}
int32_t dawn_cad_chamfer_all_edges(const void* handle, double distance, void** out,
                              DawnCadError* error) noexcept {
    return impl_dawn_cad_chamfer_all_edges(handle, distance, out, error);
}
int32_t dawn_cad_compound(const void* const* shapes, size_t count, void** out,
                      DawnCadError* error) noexcept {
    return impl_dawn_cad_compound(shapes, count, out, error);
}
int32_t dawn_cad_translate(const void* handle, double dx, double dy, double dz,
                       void** out, DawnCadError* error) noexcept {
    return impl_dawn_cad_translate(handle, dx, dy, dz, out, error);
}
int32_t dawn_cad_place(const void* handle, double dx, double dy, double dz, double rx,
                       double ry, double rz, void** out, DawnCadError* error) noexcept {
    return impl_dawn_cad_place(handle, dx, dy, dz, rx, ry, rz, out, error);
}
void dawn_cad_mesh_free(DawnCadMesh* mesh) noexcept { impl_dawn_cad_mesh_free(mesh); }
int64_t dawn_cad_mesh_vertex_count(const DawnCadMesh* mesh) noexcept {
    return impl_dawn_cad_mesh_vertex_count(mesh);
}
int64_t dawn_cad_mesh_triangle_count(const DawnCadMesh* mesh) noexcept {
    return impl_dawn_cad_mesh_triangle_count(mesh);
}
int32_t dawn_cad_mesh_copy(const DawnCadMesh* mesh, double* positions,
                       size_t positions_len, double* normals, size_t normals_len,
                       uint32_t* indices, size_t indices_len,
                       DawnCadError* error) noexcept {
    return impl_dawn_cad_mesh_copy(mesh, positions, positions_len, normals, normals_len,
                            indices, indices_len, error);
}
DawnCadMesh* dawn_cad_mesh_create(const void* handle, double deflection,
                           double angular_deflection, int32_t parallel,
                           int64_t max_vertices, int64_t max_triangles,
                           DawnCadError* error) noexcept {
    return impl_dawn_cad_mesh_create(handle, deflection, angular_deflection, parallel,
                              max_vertices, max_triangles, error);
}
DawnCadMesh* dawn_cad_mesh_create_view(const void* handle, double deflection,
                           double angular_deflection, int32_t parallel,
                           int64_t max_vertices, int64_t max_triangles,
                           int64_t* skipped, DawnCadError* error) noexcept {
    return impl_dawn_cad_mesh_create(handle, deflection, angular_deflection, parallel,
                              max_vertices, max_triangles, error, 1, skipped);
}
void dawn_cad_buffer_free(DawnCadBuffer* buffer) noexcept {
    impl_dawn_cad_buffer_free(buffer);
}
int64_t dawn_cad_buffer_size(const DawnCadBuffer* buffer) noexcept {
    return impl_dawn_cad_buffer_size(buffer);
}
int32_t dawn_cad_buffer_copy(const DawnCadBuffer* buffer, uint8_t* destination,
                         size_t capacity, DawnCadError* error) noexcept {
    return impl_dawn_cad_buffer_copy(buffer, destination, capacity, error);
}
DawnCadBuffer* dawn_cad_step_export(const void* handle, DawnCadError* error) noexcept {
    return impl_dawn_cad_step_export(handle, error);
}
DawnCadBuffer* dawn_cad_step_export_named(const char* const* names,
        const void* const* shapes, size_t count, DawnCadError* error) noexcept {
    return impl_dawn_cad_step_export_named(names, shapes, count, error);
}
void* dawn_cad_step_import(const uint8_t* data, size_t length,
                       DawnCadError* error) noexcept {
    return impl_dawn_cad_step_import(data, length, error);
}
int32_t dawn_cad_shape_y_midpoint(const void* handle, double* out,
                              DawnCadError* error) noexcept {
    return impl_dawn_cad_shape_y_midpoint(handle, out, error);
}
int32_t dawn_cad_hlr_views(const void* handle, const double* direction, const double* u_axis,
                       double tolerance, void** out, DawnCadError* error) noexcept {
    return impl_dawn_cad_hlr_views(handle, direction, u_axis, tolerance, out, error);
}
void dawn_cad_drawing_free(void* drawing) noexcept { impl_dawn_cad_drawing_free(drawing); }
int64_t dawn_cad_drawing_line_count(const void* drawing, int32_t hidden) noexcept {
    return impl_dawn_cad_drawing_line_count(drawing, hidden);
}
int64_t dawn_cad_drawing_point_count(const void* drawing, int32_t hidden,
                                 int64_t line) noexcept {
    return impl_dawn_cad_drawing_point_count(drawing, hidden, line);
}
int32_t dawn_cad_drawing_is_closed(const void* drawing, int32_t hidden,
                               int64_t line) noexcept {
    return impl_dawn_cad_drawing_is_closed(drawing, hidden, line);
}
int32_t dawn_cad_drawing_copy_points(const void* drawing, int32_t hidden, int64_t line,
                                 double* destination, size_t capacity,
                                 DawnCadError* error) noexcept {
    return impl_dawn_cad_drawing_copy_points(drawing, hidden, line, destination, capacity,
                                         error);
}
int32_t dawn_cad_section_create(const void* handle, const double* normal, double offset,
                            const double* u_axis, const double* v_axis, double tolerance,
                            void** out, DawnCadError* error) noexcept {
    return impl_dawn_cad_section_create(handle, normal, offset, u_axis, v_axis, tolerance, out,
                                    error);
}
void dawn_cad_section_free(void* section) noexcept { impl_dawn_cad_section_free(section); }
int64_t dawn_cad_section_loop_count(const void* section) noexcept {
    return impl_dawn_cad_section_loop_count(section);
}
int32_t dawn_cad_section_loop_info(const void* section, int64_t index,
                               DawnCadSectionLoopInfo* out,
                               DawnCadError* error) noexcept {
    return impl_dawn_cad_section_loop_info(section, index, out, error);
}
int32_t dawn_cad_section_loop_copy_points(const void* section, int64_t index,
                                      double* destination, size_t capacity,
                                      DawnCadError* error) noexcept {
    return impl_dawn_cad_section_loop_copy_points(section, index, destination, capacity, error);
}
int32_t dawn_cad_section_net_area(const void* section, int64_t outer, const int64_t* holes,
                              size_t hole_count, double* out,
                              DawnCadError* error) noexcept {
    return impl_dawn_cad_section_net_area(section, outer, holes, hole_count, out, error);
}

}  // extern "C"
