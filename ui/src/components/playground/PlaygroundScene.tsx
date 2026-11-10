import {
  AmbientLight,
  ArrowHelper,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  Float32BufferAttribute,
  GridHelper,
  Group,
  Mesh as ThreeMesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import type { Material } from 'three';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';

import type { ViewerMesh } from '../../viewer/scene';
import type { PrimitiveSurface } from './primitive';

export interface PlaygroundSceneHandle {
  fit(): void;
}

export interface PlaygroundSceneProps {
  mesh: ViewerMesh;
  surface: PrimitiveSurface;
  ariaLabel: string;
}

const FOV_DEG = 40;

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
  // Only reachable when the token sheet is absent (unit tests); it is not a
  // design colour, and the product always resolves the token above.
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A small, on-demand Three.js scene for the playground mesh.
 *
 * It is deliberately local to this cell: the result-panel scene renders clay
 * and flat only, while the playground's SPEC §5.9 surface control also needs a
 * wireframe material. The mesh is still exactly the backend's positions,
 * normals and indices; nothing is rebuilt or estimated.
 */
export const PlaygroundScene = forwardRef<PlaygroundSceneHandle, PlaygroundSceneProps>(
  function PlaygroundScene({ mesh, surface, ariaLabel }, ref) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const fitRef = useRef<(() => void) | null>(null);
    const [error, setError] = useState<string | null>(null);

    useImperativeHandle(ref, () => ({
      fit: () => fitRef.current?.(),
    }));

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return undefined;
      if (mesh.positions.length < 3 || mesh.indices.length < 3) {
        setError('The backend returned no triangles for this mesh.');
        return undefined;
      }

      setError(null);
      const attributes: WebGLContextAttributes = {
        alpha: true,
        antialias: true,
        powerPreference: 'high-performance',
      };
      const context =
        canvas.getContext('webgl2', attributes) ?? canvas.getContext('webgl', attributes);
      if (!context) {
        setError('The WebGL view could not start: this window has no WebGL context.');
        return undefined;
      }
      let renderer: WebGLRenderer;
      try {
        renderer = new WebGLRenderer({
          canvas,
          context,
          antialias: true,
          alpha: true,
        });
      } catch (reason) {
        setError(`The WebGL view could not start: ${messageOf(reason)}`);
        return undefined;
      }

      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.outputColorSpace = SRGBColorSpace;

      const scene = new Scene();
      const camera = new PerspectiveCamera(FOV_DEG, 1, 0.1, 100_000);
      camera.up.set(0, 0, 1);

      const min = mesh.bounds.min;
      const max = mesh.bounds.max;
      const center = new Vector3(
        (min[0] + max[0]) / 2,
        (min[1] + max[1]) / 2,
        (min[2] + max[2]) / 2,
      );
      const diagonal = Math.max(
        Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]),
        1,
      );
      const radius = diagonal / 2;

      const geometry = new BufferGeometry();
      geometry.setAttribute(
        'position',
        new Float32BufferAttribute(Float32Array.from(mesh.positions), 3),
      );
      if (mesh.normals.length === mesh.positions.length) {
        geometry.setAttribute(
          'normal',
          new Float32BufferAttribute(Float32Array.from(mesh.normals), 3),
        );
      } else {
        geometry.computeVertexNormals();
      }
      geometry.setIndex([...mesh.indices]);
      geometry.computeBoundingSphere();

      const makeFaceMaterial = (): Material => {
        if (surface === 'wireframe') {
          return new MeshBasicMaterial({
            color: tokenColor(canvas, '--ink', 0x23211e),
            wireframe: true,
          });
        }
        if (surface === 'flat') {
          return new MeshLambertMaterial({
            color: tokenColor(canvas, '--drafting-pencil-face', 0xf1ead9),
            flatShading: true,
            side: DoubleSide,
          });
        }
        return new MeshStandardMaterial({
          color: tokenColor(canvas, '--drafting-clay-face', 0xc98f6b),
          emissive: tokenColor(canvas, '--drafting-clay-shade', 0xa96b4b),
          emissiveIntensity: 0.12,
          roughness: 1,
          metalness: 0,
          side: DoubleSide,
        });
      };

      let faceMaterial = makeFaceMaterial();
      let face = new ThreeMesh(geometry, faceMaterial);
      scene.add(face);

      const ambient = new AmbientLight(new Color(1, 1, 1), 1.15);
      const keyLight = new DirectionalLight(new Color(1, 1, 1), 2.1);
      keyLight.position.set(0.85, -1.1, 1.5);
      const fillLight = new DirectionalLight(new Color(1, 1, 1), 0.55);
      fillLight.position.set(-1.1, 0.7, 0.5);
      scene.add(ambient, keyLight, fillLight);

      const gridGroup = new Group();
      const axesGroup = new Group();
      scene.add(gridGroup, axesGroup);

      const clearGroup = (group: Group): void => {
        for (const child of [...group.children]) {
          group.remove(child);
          child.traverse((object) => {
            const childGeometry = (object as ThreeMesh).geometry;
            if (childGeometry) childGeometry.dispose();
            const childMaterial = (object as ThreeMesh).material;
            if (childMaterial) disposeMaterial(childMaterial);
          });
        }
      };

      const buildGrid = (): void => {
        clearGroup(gridGroup);
        const extent = Math.max(diagonal * 2, 20);
        const minorColor = tokenColor(canvas, '--grid-minor', 0xeae6dc);
        const majorColor = tokenColor(canvas, '--grid-major', 0xdfdbd0);
        const minor = new GridHelper(extent, 40, minorColor, minorColor);
        const major = new GridHelper(extent, 8, majorColor, majorColor);
        for (const helper of [minor, major]) {
          helper.rotation.x = Math.PI / 2;
          helper.position.set(center.x, center.y, min[2]);
          const materials = Array.isArray(helper.material) ? helper.material : [helper.material];
          for (const material of materials) {
            material.transparent = true;
            material.opacity = helper === major ? 0.7 : 0.5;
            material.depthWrite = false;
          }
          gridGroup.add(helper);
        }
      };

      const buildAxes = (): void => {
        clearGroup(axesGroup);
        const origin = new Vector3(min[0], min[1], min[2]);
        const length = Math.max(diagonal * 0.2, 1);
        const headLength = length * 0.18;
        const headWidth = length * 0.09;
        axesGroup.add(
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
        );
      };

      let theta = Math.PI / 4;
      let phi = Math.PI / 3;
      let distance = 1;

      const size = (): { width: number; height: number } => ({
        width: Math.max(1, Math.floor(canvas.clientWidth || canvas.width || 1)),
        height: Math.max(1, Math.floor(canvas.clientHeight || canvas.height || 1)),
      });

      const render = (): void => {
        renderer.render(scene, camera);
      };

      const placeCamera = (): void => {
        const sinPhi = Math.sin(phi);
        camera.position.set(
          center.x + distance * sinPhi * Math.cos(theta),
          center.y + distance * sinPhi * Math.sin(theta),
          center.z + distance * Math.cos(phi),
        );
        camera.near = Math.max(distance * 0.001, 1e-4);
        camera.far = Math.max(distance * 50, diagonal * 20);
        camera.updateProjectionMatrix();
        camera.lookAt(center);
        camera.updateMatrixWorld();
        render();
      };

      const fit = (): void => {
        distance = (radius / Math.sin((FOV_DEG * Math.PI) / 360)) * 1.45;
        theta = Math.PI / 4;
        phi = Math.PI / 3;
        placeCamera();
      };
      fitRef.current = fit;

      const resize = (): void => {
        const next = size();
        renderer.setSize(next.width, next.height, false);
        camera.aspect = next.width / next.height;
        camera.updateProjectionMatrix();
        render();
      };

      const zoom = (factor: number): void => {
        distance = Math.min(radius * 40, Math.max(radius * 0.02, distance * factor));
        placeCamera();
      };

      const orbit = (deltaTheta: number, deltaPhi: number): void => {
        theta += deltaTheta;
        phi = Math.min(Math.PI - 0.05, Math.max(0.05, phi + deltaPhi));
        placeCamera();
      };

      let activePointer: number | null = null;
      let lastX = 0;
      let lastY = 0;

      const onPointerDown = (event: PointerEvent): void => {
        if (event.button !== 0 && event.button !== 1) return;
        event.preventDefault();
        activePointer = event.pointerId;
        lastX = event.clientX;
        lastY = event.clientY;
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch {
          /* happy-dom and older browsers may refuse the capture */
        }
      };

      const onPointerMove = (event: PointerEvent): void => {
        if (activePointer !== event.pointerId) return;
        const dx = event.clientX - lastX;
        const dy = event.clientY - lastY;
        lastX = event.clientX;
        lastY = event.clientY;
        event.preventDefault();
        orbit(-dx * 0.008, -dy * 0.008);
      };

      const finishPointer = (event: PointerEvent): void => {
        if (activePointer !== event.pointerId) return;
        try {
          canvas.releasePointerCapture(event.pointerId);
        } catch {
          /* the capture may already be gone */
        }
        activePointer = null;
      };

      const onWheel = (event: WheelEvent): void => {
        event.preventDefault();
        const factor = Math.pow(1.0015, -event.deltaY);
        zoom(Number.isFinite(factor) && factor > 0 ? factor : 1);
      };

      const onKeyDown = (event: KeyboardEvent): void => {
        switch (event.key) {
          case 'ArrowLeft':
            orbit(-Math.PI / 12, 0);
            break;
          case 'ArrowRight':
            orbit(Math.PI / 12, 0);
            break;
          case 'ArrowUp':
            orbit(0, -Math.PI / 12);
            break;
          case 'ArrowDown':
            orbit(0, Math.PI / 12);
            break;
          case '+':
          case '=':
            zoom(0.88);
            break;
          case '-':
          case '_':
            zoom(1 / 0.88);
            break;
          case '0':
          case 'f':
          case 'F':
            if (event.ctrlKey || event.metaKey || event.altKey) return;
            fit();
            break;
          default:
            return;
        }
        event.preventDefault();
      };

      const onContextLost = (event: Event): void => {
        event.preventDefault();
        setError('The WebGL context was lost while rendering this view.');
      };

      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointermove', onPointerMove);
      canvas.addEventListener('pointerup', finishPointer);
      canvas.addEventListener('pointercancel', finishPointer);
      canvas.addEventListener('wheel', onWheel, { passive: false });
      canvas.addEventListener('keydown', onKeyDown);
      canvas.addEventListener('webglcontextlost', onContextLost);

      const resizeObserver =
        typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
      resizeObserver?.observe(canvas);

      const themeObserver =
        typeof MutationObserver === 'function'
          ? new MutationObserver(() => {
              face.removeFromParent();
              faceMaterial.dispose();
              faceMaterial = makeFaceMaterial();
              face = new ThreeMesh(geometry, faceMaterial);
              scene.add(face);
              buildGrid();
              buildAxes();
              render();
            })
          : null;
      themeObserver?.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });

      buildGrid();
      buildAxes();
      resize();
      fit();

      return () => {
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', finishPointer);
        canvas.removeEventListener('pointercancel', finishPointer);
        canvas.removeEventListener('wheel', onWheel);
        canvas.removeEventListener('keydown', onKeyDown);
        canvas.removeEventListener('webglcontextlost', onContextLost);
        resizeObserver?.disconnect();
        themeObserver?.disconnect();
        fitRef.current = null;
        scene.traverse((object) => {
          const objectGeometry = (object as ThreeMesh).geometry;
          if (objectGeometry) objectGeometry.dispose();
          const objectMaterial = (object as ThreeMesh).material;
          if (objectMaterial) disposeMaterial(objectMaterial);
        });
        scene.clear();
        renderer.dispose();
      };
    }, [mesh, surface]);

    return (
      <div className="playground-scene">
        <canvas
          ref={canvasRef}
          className="playground-scene__canvas"
          tabIndex={0}
          role="img"
          aria-label={ariaLabel}
        />
        {error ? (
          <div className="playground-scene__error" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    );
  },
);
