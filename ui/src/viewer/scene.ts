/**
 * The Three.js viewer scene for the result panel.
 *
 * The mesh is exactly the backend's display triangulation (`design.view`):
 * no geometry is rebuilt, smoothed or estimated here. The scene renders on
 * demand, has no damping and no animation loop, and disposes every GPU object
 * when the design changes or the tab unmounts.
 *
 * `createViewerScene` is intentionally independent of `DesignResult` so the
 * Playground can reuse it with a preview or import mesh.
 */

import {
  AmbientLight,
  ArrowHelper,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  Float32BufferAttribute,
  GridHelper,
  Group,
  Line,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  OrthographicCamera,
  Plane,
  PlaneGeometry,
  Raycaster,
  Scene,
  SphereGeometry,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import type { Material } from 'three';

import type { Bounds } from '../api/types';
import type { DifferenceMeshes } from '../api/design';
import type { SectionPlane } from '../lib/ids';
import {
  VIEWER_FOV_DEG,
  boundsCenter,
  boundsDiagonal,
  cameraLimits,
  cameraPosition,
  clampRadius,
  fitRadius,
  orbit,
  standardAngles,
  zoom,
} from './camera';
import type { CameraState, StandardView } from './camera';
import { isPickGesture } from './measure';
import type { Point3 } from './measure';

export type RenderMode = 'clay' | 'flat';
export type NavigationMode = 'mouse' | 'trackpad';
export type Projection = 'perspective' | 'orthographic';

export interface ViewerMesh {
  positions: readonly number[];
  normals: readonly number[];
  indices: readonly number[];
  bounds: Bounds;
}

export interface ViewerSection {
  plane: SectionPlane;
  offsetMm: number;
}

export interface ViewerOptions {
  canvas: HTMLCanvasElement;
  mesh: ViewerMesh;
  renderMode: RenderMode;
  grid: boolean;
  axes: boolean;
  edges: boolean;
  section?: ViewerSection | null | undefined;
  onTap?: ((clientX: number, clientY: number) => void) | undefined;
  onCameraChange?: (() => void) | undefined;
  onContextLost?: ((message: string) => void) | undefined;
}

export interface ViewerHandle {
  render(): void;
  fit(): void;
  resetView(): void;
  setStandardView(view: StandardView): void;
  setNavigationMode(mode: NavigationMode): void;
  setProjection(projection: Projection): void;
  orbitBy(deltaTheta: number, deltaPhi: number): void;
  zoomBy(factor: number): void;
  setRenderMode(mode: RenderMode): void;
  setSelected?(selected: boolean): void;
  /** Tint these triangle ranges (`[first triangle, count]`) as selected. */
  setHighlightRanges?(ranges: readonly (readonly [number, number])[] | null): void;
  setDifferenceMeshes?(meshes: DifferenceMeshes | null): void;
  /** The index of the triangle under the pointer, or null. */
  pickTriangle?(clientX: number, clientY: number): number | null;
  setGrid(visible: boolean): void;
  setAxes(visible: boolean): void;
  setEdges(visible: boolean): void;
  setSection(section: ViewerSection | null): void;
  setMeasurePoints(a: Point3 | null, b: Point3 | null): void;
  pick(clientX: number, clientY: number): Point3 | null;
  project(point: Point3): { x: number; y: number } | null;
  dispose(): void;
}

const FIT_MARGIN = 1.5;

function tokenValue(canvas: HTMLCanvasElement, name: string): string {
  if (typeof getComputedStyle !== 'function') return '';
  return getComputedStyle(canvas).getPropertyValue(name).trim();
}

function tokenColor(canvas: HTMLCanvasElement, name: string, fallback: number): Color {
  const value = tokenValue(canvas, name);
  const color = new Color();
  if (value.length > 0) {
    try {
      color.set(value);
      return color;
    } catch {
      /* fall through to the technical fallback */
    }
  }
  // Only reachable when the token sheet is absent (unit tests). It is not a
  // design colour; the product always resolves the token above.
  color.setHex(fallback);
  return color;
}

function disposeMaterial(material: Material | Material[] | undefined): void {
  if (!material) return;
  if (Array.isArray(material)) {
    for (const entry of material) entry.dispose();
    return;
  }
  material.dispose();
}

function disableDepthTest(material: Material | Material[]): void {
  if (Array.isArray(material)) {
    for (const entry of material) entry.depthTest = false;
    return;
  }
  material.depthTest = false;
}

function clearGroup(group: Group): void {
  for (const child of [...group.children]) {
    group.remove(child);
    child.traverse((object) => {
      const geometry = (object as Mesh).geometry;
      if (geometry) geometry.dispose();
      const material = (object as Mesh).material;
      if (material) disposeMaterial(material);
    });
  }
}

function finitePoint(value: Point3 | null): Point3 | null {
  if (!value) return null;
  if (![value.x, value.y, value.z].every((entry) => Number.isFinite(entry))) return null;
  return value;
}

export function createViewerScene(options: ViewerOptions): ViewerHandle {
  const { canvas, mesh } = options;
  if (mesh.positions.length < 3 || mesh.indices.length < 3) {
    throw new Error('The backend returned no triangles for this design.');
  }

  const renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = SRGBColorSpace;

  const scene = new Scene();
  const root = new Group();
  scene.add(root);

  const center = boundsCenter(mesh.bounds);
  const diagonal = boundsDiagonal(mesh.bounds);
  const limits = cameraLimits(mesh.bounds);
  const sphereRadius = diagonal / 2;

  const perspective = new PerspectiveCamera(VIEWER_FOV_DEG, 1, 0.1, 1000);
  const orthographic = new OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  let camera: PerspectiveCamera | OrthographicCamera = perspective;
  // Left-drag orbit is the default: it works on every trackpad and one-button
  // mouse. The middle-button CAD mapping is an explicit choice in the view menu.
  let navigationMode: NavigationMode = 'trackpad';
  let animation = 0;
  camera.up.set(0, 0, 1);

  const ambient = new AmbientLight(new Color(1, 1, 1), 1.05);
  const keyLight = new DirectionalLight(new Color(1, 1, 1), 1.45);
  keyLight.position.set(0.85, -1.1, 1.5);
  const fillLight = new DirectionalLight(new Color(1, 1, 1), 0.35);
  fillLight.position.set(-1.1, 0.7, 0.5);
  scene.add(ambient, keyLight, fillLight);

  const gridGroup = new Group();
  const axesGroup = new Group();
  const sectionGroup = new Group();
  const measureGroup = new Group();
  const differenceGroup = new Group();
  root.add(gridGroup, axesGroup, sectionGroup, measureGroup, differenceGroup);

  let renderMode = options.renderMode;
  let showGrid = options.grid;
  let showAxes = options.axes;
  let showEdges = options.edges;
  let section = options.section ?? null;
  let differenceActive = false;

  let meshGeometry = new BufferGeometry();
  let faceMesh: Mesh | null = null;
  let faceMaterial: MeshStandardMaterial | MeshLambertMaterial | null = null;
  let edgeLine: LineSegments | null = null;
  let edgeMaterial: LineBasicMaterial | null = null;

  let state: CameraState = {
    ...standardAngles('iso'),
    radius: fitRadius(sphereRadius, VIEWER_FOV_DEG, 1, FIT_MARGIN),
    target: center,
  };

  let measureA: Point3 | null = null;
  let measureB: Point3 | null = null;

  function size(): { width: number; height: number } {
    const width = Math.max(1, Math.floor(canvas.clientWidth || canvas.width || 1));
    const height = Math.max(1, Math.floor(canvas.clientHeight || canvas.height || 1));
    return { width, height };
  }

  function render(): void {
    renderer.render(scene, camera);
  }

  function notifyCamera(): void {
    options.onCameraChange?.();
  }

  function applyCamera(): void {
    const position = cameraPosition(state);
    camera.position.set(position.x, position.y, position.z);
    camera.up.set(0, 0, 1);
    camera.near = Math.max(state.radius * 0.001, 1e-4);
    camera.far = Math.max(state.radius * 20, diagonal * 8);
    if (camera instanceof OrthographicCamera) {
      const aspect = size().width / size().height;
      const halfHeight = state.radius * Math.tan((VIEWER_FOV_DEG * Math.PI) / 360);
      camera.left = -halfHeight * aspect;
      camera.right = halfHeight * aspect;
      camera.top = halfHeight;
      camera.bottom = -halfHeight;
    }
    camera.updateProjectionMatrix();
    camera.lookAt(state.target.x, state.target.y, state.target.z);
    camera.updateMatrixWorld();
  }

  function resize(): void {
    const next = size();
    renderer.setSize(next.width, next.height, false);
    perspective.aspect = next.width / next.height;
    applyCamera();
    render();
    notifyCamera();
  }

  function fit(): void {
    cancelAnimationFrame(animation);
    state = {
      ...state,
      target: center,
      radius: clampRadius(
        fitRadius(sphereRadius, VIEWER_FOV_DEG, perspective.aspect || 1, FIT_MARGIN),
        limits,
      ),
    };
    applyCamera();
    render();
    notifyCamera();
  }

  function resetView(): void {
    state = { ...standardAngles('iso'), radius: state.radius, target: center };
    fit();
  }

  function setStandardView(view: StandardView): void {
    cancelAnimationFrame(animation);
    const start = state;
    const angles = standardAngles(view);
    const end = { ...state, ...angles, target: center, radius: clampRadius(fitRadius(sphereRadius, VIEWER_FOV_DEG, perspective.aspect || 1, FIT_MARGIN), limits) };
    if (typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      state = end; applyCamera(); render(); notifyCamera(); return;
    }
    const durationToken = tokenValue(canvas, '--motion-base');
    const duration = durationToken.endsWith('ms') ? parseFloat(durationToken) : durationToken.endsWith('s') ? parseFloat(durationToken) * 1000 : 200;
    if (!Number.isFinite(duration) || duration <= 0) { state = end; applyCamera(); render(); notifyCamera(); return; }
    const started = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - started) / duration);
      const eased = t * (2 - t);
      const delta = Math.atan2(Math.sin(end.theta - start.theta), Math.cos(end.theta - start.theta));
      state = { theta: start.theta + delta * eased, phi: start.phi + (end.phi - start.phi) * eased, radius: start.radius + (end.radius - start.radius) * eased, target: { x: start.target.x + (end.target.x - start.target.x) * eased, y: start.target.y + (end.target.y - start.target.y) * eased, z: start.target.z + (end.target.z - start.target.z) * eased } };
      applyCamera(); render(); notifyCamera();
      if (t < 1) animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
  }

  function orbitBy(deltaTheta: number, deltaPhi: number): void {
    cancelAnimationFrame(animation);
    state = orbit(state, deltaTheta, deltaPhi);
    applyCamera();
    render();
    notifyCamera();
  }

  function zoomBy(factor: number): void {
    cancelAnimationFrame(animation);
    state = zoom(state, factor, limits);
    applyCamera();
    render();
    notifyCamera();
  }

  function panBy(dx: number, dy: number): void {
    cancelAnimationFrame(animation);
    const { height } = size();
    const worldPerPixel =
      (2 * state.radius * Math.tan((VIEWER_FOV_DEG * Math.PI) / 360)) / Math.max(1, height);
    const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const up = new Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    state = {
      ...state,
      target: {
        x: state.target.x - right.x * dx * worldPerPixel + up.x * dy * worldPerPixel,
        y: state.target.y - right.y * dx * worldPerPixel + up.y * dy * worldPerPixel,
        z: state.target.z - right.z * dx * worldPerPixel + up.z * dy * worldPerPixel,
      },
    };
    applyCamera();
    render();
    notifyCamera();
  }

  let selected = false;
  let highlightRanges: readonly (readonly [number, number])[] | null = null;
  let highlightMaterial: MeshStandardMaterial | MeshLambertMaterial | null = null;

  /**
   * Split the mesh into geometry groups so the selected part's triangles draw
   * with the accent material and the rest with the normal one. Without
   * ranges the mesh is one group and one material again.
   */
  function applyHighlight(): void {
    if (!faceMesh || !faceMaterial) return;
    meshGeometry.clearGroups();
    highlightMaterial?.dispose();
    highlightMaterial = null;
    const total = (meshGeometry.getIndex()?.count ?? 0) / 3;
    if (!highlightRanges || highlightRanges.length === 0 || total === 0) {
      faceMaterial.dispose();
      faceMaterial = faceMaterialFor(renderMode);
      faceMesh.material = faceMaterial;
      return;
    }
    const wasSelected = selected;
    selected = true;
    highlightMaterial = faceMaterialFor(renderMode);
    selected = wasSelected;
    // The other parts go neutral while one is selected, so the accent never
    // has to compete with the clay colour.
    faceMaterial.dispose();
    faceMaterial = faceMaterialFor('flat');
    const ranges = [...highlightRanges].sort((a, b) => a[0] - b[0]);
    let cursor = 0;
    for (const [first, count] of ranges) {
      const start = Math.max(cursor, Math.min(first, total));
      const end = Math.min(total, first + count);
      if (start > cursor) meshGeometry.addGroup(cursor * 3, (start - cursor) * 3, 0);
      if (end > start) meshGeometry.addGroup(start * 3, (end - start) * 3, 1);
      cursor = Math.max(cursor, end);
    }
    if (cursor < total) meshGeometry.addGroup(cursor * 3, (total - cursor) * 3, 0);
    faceMesh.material = [faceMaterial, highlightMaterial];
  }

  function faceMaterialFor(mode: RenderMode): MeshStandardMaterial | MeshLambertMaterial {
    if (mode === 'flat') {
      return new MeshLambertMaterial({
        transparent: differenceActive, opacity: differenceActive ? 0.25 : 1, depthWrite: !differenceActive,
        color: tokenColor(canvas, selected ? '--accent' : '--drafting-pencil-face', 0xf1ead9),
        emissive: tokenColor(canvas, '--drafting-pencil-shade', 0xe4dcc7),
        emissiveIntensity: 0.12,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
    }
    return new MeshStandardMaterial({
      transparent: differenceActive, opacity: differenceActive ? 0.25 : 1, depthWrite: !differenceActive,
      color: tokenColor(canvas, selected ? '--accent' : '--drafting-clay-face', 0xc98f6b),
      roughness: 1,
      metalness: 0,
      emissive: tokenColor(canvas, '--drafting-clay-shade', 0xa96b4b),
      emissiveIntensity: 0.12,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
  }

  function buildMesh(): void {
    meshGeometry.dispose();
    meshGeometry = new BufferGeometry();
    meshGeometry.setAttribute('position', new Float32BufferAttribute(Float32Array.from(mesh.positions), 3));
    if (mesh.normals.length === mesh.positions.length) {
      meshGeometry.setAttribute('normal', new Float32BufferAttribute(Float32Array.from(mesh.normals), 3));
    } else {
      meshGeometry.computeVertexNormals();
    }
    meshGeometry.setIndex([...mesh.indices]);
    meshGeometry.computeBoundingSphere();

    if (faceMesh) {
      root.remove(faceMesh);
      faceMaterial?.dispose();
    }
    faceMaterial = faceMaterialFor(renderMode);
    faceMesh = new Mesh(meshGeometry, faceMaterial);
    root.add(faceMesh);
    applyHighlight();
    buildEdges();
  }

  function buildEdges(): void {
    if (edgeLine) {
      root.remove(edgeLine);
      edgeLine.geometry.dispose();
      edgeMaterial?.dispose();
      edgeLine = null;
      edgeMaterial = null;
    }
    edgeMaterial = new LineBasicMaterial({
      color: tokenColor(canvas, '--ink', 0x23211e),
      transparent: true,
      opacity: 0.55,
      depthTest: true,
    });
    edgeLine = new LineSegments(new EdgesGeometry(meshGeometry, 22), edgeMaterial);
    edgeLine.visible = showEdges;
    edgeLine.renderOrder = 2;
    root.add(edgeLine);
  }

  function buildGrid(): void {
    clearGroup(gridGroup);
    if (!showGrid) return;
    const extent = Math.max(diagonal * 2, 20);
    const minorColor = tokenColor(canvas, '--grid-minor', 0xeae6dc);
    const majorColor = tokenColor(canvas, '--grid-major', 0xdfdbd0);
    const minor = new GridHelper(extent, 40, minorColor, minorColor);
    const major = new GridHelper(extent, 8, majorColor, majorColor);
    for (const helper of [minor, major]) {
      helper.rotation.x = Math.PI / 2;
      helper.position.set(center.x, center.y, mesh.bounds.min[2]);
      const materials = Array.isArray(helper.material) ? helper.material : [helper.material];
      for (const material of materials) {
        material.transparent = true;
        material.opacity = helper === major ? 0.75 : 0.55;
        material.depthWrite = false;
      }
      gridGroup.add(helper);
    }
    major.position.z += diagonal * 0.0005;
  }

  function buildAxes(): void {
    clearGroup(axesGroup);
    if (!showAxes) return;
    const origin = new Vector3(mesh.bounds.min[0], mesh.bounds.min[1], mesh.bounds.min[2]);
    const length = Math.max(diagonal * 0.28, 1);
    const headLength = length * 0.16;
    const headWidth = length * 0.08;
    const arrows = [
      new ArrowHelper(
        new Vector3(1, 0, 0),
        origin,
        length,
        tokenColor(canvas, '--redline', 0xc84b31).getHex(),
        headLength,
        headWidth,
      ),
      new ArrowHelper(
        new Vector3(0, 1, 0),
        origin,
        length,
        tokenColor(canvas, '--stamp', 0x2a6b4c).getHex(),
        headLength,
        headWidth,
      ),
      new ArrowHelper(
        new Vector3(0, 0, 1),
        origin,
        length,
        tokenColor(canvas, '--prussian', 0x2b5b84).getHex(),
        headLength,
        headWidth,
      ),
    ];
    for (const arrow of arrows) {
      disableDepthTest(arrow.line.material);
      disableDepthTest(arrow.cone.material);
      arrow.line.renderOrder = 8;
      arrow.cone.renderOrder = 8;
      axesGroup.add(arrow);
    }
  }

  function buildSection(): void {
    clearGroup(sectionGroup);
    if (!section || !Number.isFinite(section.offsetMm)) return;
    const [minX, minY, minZ] = mesh.bounds.min;
    const [maxX, maxY, maxZ] = mesh.bounds.max;
    const sizeX = Math.max(maxX - minX, 1e-4);
    const sizeY = Math.max(maxY - minY, 1e-4);
    const sizeZ = Math.max(maxZ - minZ, 1e-4);
    let width = sizeX;
    let height = sizeY;
    let normal = new Vector3(0, 0, 1);
    if (section.plane === 'XZ') {
      width = sizeX;
      height = sizeZ;
      normal = new Vector3(0, 1, 0);
    } else if (section.plane === 'YZ') {
      width = sizeZ;
      height = sizeY;
      normal = new Vector3(1, 0, 0);
    }
    const geometry = new PlaneGeometry(width * 1.08, height * 1.08);
    const material = new MeshBasicMaterial({
      color: tokenColor(canvas, '--redline', 0xc84b31),
      transparent: true,
      opacity: 0.08,
      side: DoubleSide,
      depthWrite: false,
    });
    const plane = new Mesh(geometry, material);
    plane.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), normal);
    plane.position.set(center.x, center.y, center.z);
    if (section.plane === 'XY') plane.position.z = section.offsetMm;
    else if (section.plane === 'XZ') plane.position.y = section.offsetMm;
    else plane.position.x = section.offsetMm;

    const lineMaterial = new LineBasicMaterial({
      color: tokenColor(canvas, '--redline', 0xc84b31),
      transparent: true,
      opacity: 0.8,
    });
    const outline = new LineSegments(new EdgesGeometry(geometry), lineMaterial);
    plane.add(outline);
    sectionGroup.add(plane);
  }

  function buildMeasure(): void {
    clearGroup(measureGroup);
    const a = finitePoint(measureA);
    const b = finitePoint(measureB);
    if (!a && !b) return;
    const radius = Math.max(diagonal * 0.006, 0.05);
    const markerGeometry = new SphereGeometry(radius, 12, 8);
    const markerMaterial = new MeshBasicMaterial({
      color: tokenColor(canvas, '--redline', 0xc84b31),
      depthTest: false,
    });
    for (const point of [a, b]) {
      if (!point) continue;
      const marker = new Mesh(markerGeometry, markerMaterial);
      marker.position.set(point.x, point.y, point.z);
      marker.renderOrder = 10;
      measureGroup.add(marker);
    }
    if (a && b) {
      const lineGeometry = new BufferGeometry().setFromPoints([
        new Vector3(a.x, a.y, a.z),
        new Vector3(b.x, b.y, b.z),
      ]);
      const lineMaterial = new LineBasicMaterial({
        color: tokenColor(canvas, '--redline', 0xc84b31),
        depthTest: false,
        transparent: true,
        opacity: 0.95,
      });
      const line = new Line(lineGeometry, lineMaterial);
      line.renderOrder = 10;
      measureGroup.add(line);
    }
  }

  function applyTheme(): void {
    if (faceMesh && faceMaterial) {
      faceMesh.removeFromParent();
      faceMaterial.dispose();
      faceMaterial = faceMaterialFor(renderMode);
      faceMesh = new Mesh(meshGeometry, faceMaterial);
      root.add(faceMesh);
    }
    buildEdges();
    buildGrid();
    buildAxes();
    buildSection();
    buildMeasure();
    render();
  }

  function pick(clientX: number, clientY: number): Point3 | null {
    if (!faceMesh) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const pointer = new Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new Raycaster();
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObject(faceMesh, false)[0];
    if (!hit) return null;
    if (!hit.face) return null;
    const positions = meshGeometry.getAttribute('position');
    const vertices = [hit.face.a, hit.face.b, hit.face.c].map((index) => new Vector3().fromBufferAttribute(positions, index).applyMatrix4(faceMesh!.matrixWorld));
    const nearest = vertices.reduce((best, vertex) => vertex.distanceToSquared(hit.point) < best.distanceToSquared(hit.point) ? vertex : best);
    return { x: nearest.x, y: nearest.y, z: nearest.z };
  }

  function project(point: Point3): { x: number; y: number } | null {
    const vector = new Vector3(point.x, point.y, point.z).project(camera);
    if (!Number.isFinite(vector.x) || !Number.isFinite(vector.y)) return null;
    if (vector.z < -1 || vector.z > 1) return null;
    const { width, height } = size();
    return { x: (vector.x * 0.5 + 0.5) * width, y: (-vector.y * 0.5 + 0.5) * height };
  }

  let activePointer: number | null = null;
  let downX = 0;
  let downY = 0;
  let lastX = 0;
  let lastY = 0;
  let panning = false;
  let dragging = false;

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 && event.button !== 1 && !(navigationMode === 'trackpad' && event.button === 2)) return;
    event.preventDefault();
    canvas.focus({ preventScroll: true });
    activePointer = event.pointerId;
    downX = event.clientX;
    downY = event.clientY;
    lastX = event.clientX;
    lastY = event.clientY;
    panning = (event.shiftKey && (navigationMode === 'trackpad' || event.button === 1)) || (navigationMode === 'trackpad' && event.button === 2);
    dragging = false;
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      /* happy-dom and older browsers may refuse the capture */
    }
  }

  function onPointerMove(event: PointerEvent): void {
    if (activePointer !== event.pointerId) return;
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    if (!dragging && !isPickGesture(event.clientX - downX, event.clientY - downY)) {
      dragging = true;
    }
    if (!dragging) return;
    event.preventDefault();
    lastX = event.clientX;
    lastY = event.clientY;
    if (panning) panBy(dx, dy);
    else if (navigationMode === 'trackpad' || event.buttons === 4) orbitBy(-dx * 0.008, -dy * 0.008);
  }

  function finishPointer(event: PointerEvent): void {
    if (activePointer !== event.pointerId) return;
    try {
      canvas.releasePointerCapture(event.pointerId);
    } catch {
      /* the capture may already be gone */
    }
    activePointer = null;
    if (!dragging && event.button === 0 && !event.shiftKey) {
      options.onTap?.(event.clientX, event.clientY);
    }
    dragging = false;
    panning = false;
  }

  function onPointerCancel(): void {
    activePointer = null;
    dragging = false;
    panning = false;
  }

  function onWheel(event: WheelEvent): void {
    event.preventDefault();
    // A browser wheel notch is ~100 px; this gives exactly 1.2× per notch and
    // proportional, unsmoothed motion on a trackpad.
    const factor = Math.pow(1.2, -event.deltaY / 100);
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) { zoomBy(factor); return; }
    const pointer = new Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new Raycaster();
    ray.setFromCamera(pointer, camera);
    const plane = new Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new Vector3()), new Vector3(state.target.x, state.target.y, state.target.z));
    const before = ray.ray.intersectPlane(plane, new Vector3());
    zoomBy(Number.isFinite(factor) && factor > 0 ? factor : 1);
    ray.setFromCamera(pointer, camera);
    const after = ray.ray.intersectPlane(plane, new Vector3());
    if (before && after) {
      const delta = before.sub(after);
      state = { ...state, target: { x: state.target.x + delta.x, y: state.target.y + delta.y, z: state.target.z + delta.z } };
      applyCamera(); render(); notifyCamera();
    }
  }

  function onContextLost(event: Event): void {
    event.preventDefault();
    options.onContextLost?.('The WebGL context was lost while rendering this view.');
  }

  const onContextMenu = (event: Event) => event.preventDefault();
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', finishPointer);
  canvas.addEventListener('pointercancel', onPointerCancel);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('webglcontextlost', onContextLost);

  const resizeObserver =
    typeof ResizeObserver === 'function' ? new ResizeObserver(() => resize()) : null;
  resizeObserver?.observe(canvas);

  const themeObserver =
    typeof MutationObserver === 'function'
      ? new MutationObserver(() => applyTheme())
      : null;
  if (themeObserver && typeof document !== 'undefined') {
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
  }

  buildMesh();
  buildGrid();
  buildAxes();
  buildSection();
  resize();
  applyCamera();
  fit();

  return {
    render,
    fit,
    resetView,
    setStandardView,
    setNavigationMode(mode) { navigationMode = mode; },
    setProjection(projection) { camera = projection === 'orthographic' ? orthographic : perspective; applyCamera(); render(); notifyCamera(); },
    orbitBy,
    zoomBy,
    setRenderMode(mode) {
      if (mode === renderMode) return;
      renderMode = mode;
      if (faceMesh && faceMaterial) {
        faceMesh.removeFromParent();
        faceMaterial.dispose();
        faceMaterial = faceMaterialFor(mode);
        faceMesh = new Mesh(meshGeometry, faceMaterial);
        root.add(faceMesh);
        applyHighlight();
      }
      render();
    },
    setHighlightRanges(ranges) {
      highlightRanges = ranges && ranges.length > 0 ? ranges : null;
      applyHighlight();
      render();
    },
    setDifferenceMeshes(meshes) {
      clearGroup(differenceGroup);
      differenceActive = meshes !== null;
      applyHighlight();
      if (meshes) for (const [key, token, fallback] of [['added', '--success', 0x48855e], ['removed', '--danger', 0xb5533d]] as const) {
        const part = meshes[key];
        if (!part) continue;
        const geometry = new BufferGeometry();
        geometry.setAttribute('position', new Float32BufferAttribute(Float32Array.from(part.positions), 3));
        geometry.setAttribute('normal', new Float32BufferAttribute(Float32Array.from(part.normals), 3));
        geometry.setIndex(part.indices);
        const material = new MeshStandardMaterial({ color: tokenColor(canvas, token, fallback), roughness: 0.8, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 });
        differenceGroup.add(new Mesh(geometry, material));
      }
      render();
    },
    pickTriangle(clientX, clientY) {
      if (!faceMesh) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const pointer = new Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      const raycaster = new Raycaster();
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObject(faceMesh, false)[0];
      return hit && typeof hit.faceIndex === 'number' ? hit.faceIndex : null;
    },
    setSelected(value) {
      if (selected === value) return;
      selected = value;
      if (faceMesh && faceMaterial) {
        faceMaterial.dispose();
        faceMaterial = faceMaterialFor(renderMode);
        faceMesh.material = faceMaterial;
        applyHighlight();
      }
      render();
    },
    setGrid(visible) {
      showGrid = visible;
      buildGrid();
      render();
    },
    setAxes(visible) {
      showAxes = visible;
      buildAxes();
      render();
    },
    setEdges(visible) {
      showEdges = visible;
      if (edgeLine) edgeLine.visible = visible;
      render();
    },
    setSection(next) {
      section = next;
      buildSection();
      render();
    },
    setMeasurePoints(a, b) {
      measureA = finitePoint(a);
      measureB = finitePoint(b);
      buildMeasure();
      render();
    },
    pick,
    project,
    dispose() {
      cancelAnimationFrame(animation);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', finishPointer);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      scene.traverse((object) => {
        const geometry = (object as Mesh).geometry;
        if (geometry) geometry.dispose();
        const material = (object as Mesh).material;
        if (material) disposeMaterial(material);
      });
      scene.clear();
      renderer.dispose();
    },
  };
}
