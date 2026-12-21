/**
 * Deterministic, 100% CPU Canvas 2D silhouette → polygon tracer.
 *
 * Nothing here calls a model or a remote service: the same RGBA buffer always
 * produces the same simplified closed polygon, scaled to a requested width.
 * The output matches the Rust `SilhouetteContext` contract in `schemas.rs`.
 */

import type { SilhouetteContext, SketchPlane } from '../api/types';

export type { SketchPlane };

export interface TraceSilhouetteOptions {
  /** Bounding-box width in millimetres (default 100). */
  targetWidthMm?: number | undefined;
  /** Maximum retained vertices (clamped to 3..=64, default 48). */
  maxVertices?: number | undefined;
}

export interface TracedSilhouette {
  points: [number, number][];
  width_mm: number;
  height_mm: number;
}

export interface TraceImageOptions {
  filename?: string | undefined;
  plane?: SketchPlane | undefined;
  targetWidthMm?: number | undefined;
}

const FOREGROUND_ERROR = 'Could not detect a clear foreground silhouette in this image.';
const DEFAULT_TARGET_WIDTH_MM = 100;
const DEFAULT_MAX_VERTICES = 48;
const MIN_VERTICES = 8;
const MAX_VERTICES_HARD_LIMIT = 64;
const MAX_TRACE_SIDE = 256;
const MIN_VERTEX_SPACING_MM = 0.05;
const MIN_DISTANCE_DELTA = 24;
const MAX_RGB_DISTANCE = Math.sqrt(3) * 255;

interface Point {
  x: number;
  y: number;
}

interface Edge {
  sx: number;
  sy: number;
  ex: number;
  ey: number;
  used: boolean;
}

function round2(value: number): number {
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Build the foreground mask from alpha transparency when present, otherwise
 * from the RGB distance to the median border colour with an Otsu threshold.
 */
function detectForeground(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8Array {
  const total = width * height;
  let transparent = 0;
  let opaque = 0;
  for (let index = 0; index < total; index += 1) {
    if (rgba[index * 4 + 3]! < 128) transparent += 1;
    else opaque += 1;
  }

  const mask = new Uint8Array(total);
  if (transparent > 0 && opaque > 0) {
    for (let index = 0; index < total; index += 1) {
      mask[index] = rgba[index * 4 + 3]! >= 128 ? 1 : 0;
    }
    return mask;
  }

  // Sample every pixel on the four border edges for the background colour.
  const borderR: number[] = [];
  const borderG: number[] = [];
  const borderB: number[] = [];
  const sample = (x: number, y: number): void => {
    const offset = (y * width + x) * 4;
    borderR.push(rgba[offset]!);
    borderG.push(rgba[offset + 1]!);
    borderB.push(rgba[offset + 2]!);
  };
  for (let x = 0; x < width; x += 1) {
    sample(x, 0);
    if (height > 1) sample(x, height - 1);
  }
  for (let y = 1; y < height - 1; y += 1) {
    sample(0, y);
    if (width > 1) sample(width - 1, y);
  }
  const bgR = median(borderR);
  const bgG = median(borderG);
  const bgB = median(borderB);

  const distances = new Float32Array(total);
  let minDistance = Infinity;
  let maxDistance = -Infinity;
  const histogram = new Float64Array(256);
  for (let index = 0; index < total; index += 1) {
    const offset = index * 4;
    const dr = rgba[offset]! - bgR;
    const dg = rgba[offset + 1]! - bgG;
    const db = rgba[offset + 2]! - bgB;
    const distance = Math.sqrt(dr * dr + dg * dg + db * db);
    distances[index] = distance;
    if (distance < minDistance) minDistance = distance;
    if (distance > maxDistance) maxDistance = distance;
    const bin = Math.min(255, Math.floor((distance / MAX_RGB_DISTANCE) * 256));
    histogram[bin]! += 1;
  }

  // A solid or nearly blank image has no separable foreground.
  if (!Number.isFinite(maxDistance - minDistance) || maxDistance - minDistance < MIN_DISTANCE_DELTA) {
    throw new Error(FOREGROUND_ERROR);
  }

  // Otsu's method on the 256-bin Euclidean RGB distance histogram.
  let weightedSum = 0;
  for (let bin = 0; bin < 256; bin += 1) weightedSum += bin * histogram[bin]!;
  let backgroundWeight = 0;
  let backgroundSum = 0;
  let bestVariance = -1;
  let bestSeparation = 0;
  let bestThresholdBin = -1;
  for (let bin = 0; bin < 256; bin += 1) {
    backgroundWeight += histogram[bin]!;
    if (backgroundWeight === 0) continue;
    const foregroundWeight = total - backgroundWeight;
    if (foregroundWeight === 0) break;
    backgroundSum += bin * histogram[bin]!;
    const backgroundMean = backgroundSum / backgroundWeight;
    const foregroundMean = (weightedSum - backgroundSum) / foregroundWeight;
    const separation = Math.abs(backgroundMean - foregroundMean);
    const variance = backgroundWeight * foregroundWeight * separation * separation;
    if (variance > bestVariance) {
      bestVariance = variance;
      bestSeparation = separation;
      bestThresholdBin = bin;
    }
  }
  if (bestThresholdBin < 0 || bestVariance <= 0 || bestSeparation < (MIN_DISTANCE_DELTA / MAX_RGB_DISTANCE) * 256) {
    throw new Error(FOREGROUND_ERROR);
  }

  const threshold = ((bestThresholdBin + 1) / 256) * MAX_RGB_DISTANCE;
  let foregroundCount = 0;
  for (let index = 0; index < total; index += 1) {
    if (distances[index]! >= threshold) {
      mask[index] = 1;
      foregroundCount += 1;
    }
  }
  if (foregroundCount === 0 || foregroundCount === total) {
    throw new Error(FOREGROUND_ERROR);
  }
  return mask;
}

/** Keep only the largest 4-connected foreground component. */
function largestComponentMask(mask: Uint8Array, width: number, height: number): Uint8Array {
  const total = width * height;
  const labels = new Int32Array(total).fill(-1);
  const queue = new Int32Array(total);
  let nextLabel = 0;
  let bestLabel = -1;
  let bestSize = 0;

  for (let start = 0; start < total; start += 1) {
    if (mask[start] !== 1 || labels[start] !== -1) continue;
    let head = 0;
    let tail = 0;
    queue[tail] = start;
    tail += 1;
    labels[start] = nextLabel;
    while (head < tail) {
      const current = queue[head]!;
      head += 1;
      const x = current % width;
      const y = (current - x) / width;
      if (x > 0) {
        const neighbor = current - 1;
        if (mask[neighbor] === 1 && labels[neighbor] === -1) {
          labels[neighbor] = nextLabel;
          queue[tail] = neighbor;
          tail += 1;
        }
      }
      if (x + 1 < width) {
        const neighbor = current + 1;
        if (mask[neighbor] === 1 && labels[neighbor] === -1) {
          labels[neighbor] = nextLabel;
          queue[tail] = neighbor;
          tail += 1;
        }
      }
      if (y > 0) {
        const neighbor = current - width;
        if (mask[neighbor] === 1 && labels[neighbor] === -1) {
          labels[neighbor] = nextLabel;
          queue[tail] = neighbor;
          tail += 1;
        }
      }
      if (y + 1 < height) {
        const neighbor = current + width;
        if (mask[neighbor] === 1 && labels[neighbor] === -1) {
          labels[neighbor] = nextLabel;
          queue[tail] = neighbor;
          tail += 1;
        }
      }
    }
    if (tail > bestSize) {
      bestSize = tail;
      bestLabel = nextLabel;
    }
    nextLabel += 1;
  }

  if (bestLabel < 0 || bestSize < 3) throw new Error(FOREGROUND_ERROR);
  const component = new Uint8Array(total);
  for (let index = 0; index < total; index += 1) {
    if (labels[index] === bestLabel) component[index] = 1;
  }
  return component;
}

function signedAreaScreen(points: readonly Point[]): number {
  let twice = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]!;
    const next = points[(index + 1) % points.length]!;
    twice += current.x * next.y - next.x * current.y;
  }
  return twice / 2;
}

/**
 * Trace the outer boundary of a foreground component on the pixel-grid crack
 * boundary. Every foreground pixel contributes its exposed unit edges, all
 * directed with the foreground on the right; following them produces the
 * closed outer contour without pixel-centre stair-step ambiguity.
 */
function traceOuterBoundary(component: Uint8Array, width: number, height: number): Point[] {
  const adjacency = new Map<string, Edge[]>();
  const addEdge = (sx: number, sy: number, ex: number, ey: number): void => {
    const key = `${sx},${sy}`;
    const edge: Edge = { sx, sy, ex, ey, used: false };
    const list = adjacency.get(key);
    if (list) list.push(edge);
    else adjacency.set(key, [edge]);
  };
  const isForeground = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < width && y < height && component[y * width + x] === 1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (component[y * width + x] !== 1) continue;
      if (!isForeground(x, y - 1)) addEdge(x, y, x + 1, y);
      if (!isForeground(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1);
      if (!isForeground(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1);
      if (!isForeground(x - 1, y)) addEdge(x, y + 1, x, y);
    }
  }

  let bestLoop: Point[] = [];
  let bestArea = 0;
  const edgeBudget = component.length * 4 + 8;
  for (const list of adjacency.values()) {
    for (const startEdge of list) {
      if (startEdge.used) continue;
      startEdge.used = true;
      const startX = startEdge.sx;
      const startY = startEdge.sy;
      let cursorX = startEdge.ex;
      let cursorY = startEdge.ey;
      const loop: Point[] = [{ x: startX, y: startY }];
      let closed = false;
      let guard = 0;
      while (guard < edgeBudget) {
        guard += 1;
        if (cursorX === startX && cursorY === startY) {
          closed = true;
          break;
        }
        loop.push({ x: cursorX, y: cursorY });
        const outgoing = adjacency.get(`${cursorX},${cursorY}`);
        let nextEdge: Edge | null = null;
        if (outgoing) {
          for (const candidate of outgoing) {
            if (!candidate.used) {
              nextEdge = candidate;
              break;
            }
          }
        }
        if (!nextEdge) break;
        nextEdge.used = true;
        cursorX = nextEdge.ex;
        cursorY = nextEdge.ey;
      }
      if (!closed || loop.length < 3) continue;
      const area = signedAreaScreen(loop);
      const magnitude = Math.abs(area);
      if (area > 0 && magnitude > bestArea) {
        bestArea = magnitude;
        bestLoop = loop;
      } else if (bestArea === 0 && magnitude > bestArea) {
        bestArea = magnitude;
        bestLoop = loop;
      }
    }
  }
  if (bestLoop.length < 3) throw new Error(FOREGROUND_ERROR);
  return bestLoop;
}

function pointSegmentDistance(point: Point, start: Point, end: Point): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (dx === 0 && dy === 0) return Math.hypot(point.x - start.x, point.y - start.y);
  const lengthSq = dx * dx + dy * dy;
  let t = ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const px = start.x + t * dx;
  const py = start.y + t * dy;
  return Math.hypot(point.x - px, point.y - py);
}

function rdpOpen(points: readonly Point[], epsilon: number): Point[] {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [startIndex, endIndex] = stack.pop()!;
    let farthest = -1;
    let farthestDistance = -1;
    const startPoint = points[startIndex]!;
    const endPoint = points[endIndex]!;
    for (let index = startIndex + 1; index < endIndex; index += 1) {
      const distance = pointSegmentDistance(points[index]!, startPoint, endPoint);
      if (distance > farthestDistance) {
        farthestDistance = distance;
        farthest = index;
      }
    }
    if (farthest >= 0 && farthestDistance > epsilon) {
      keep[farthest] = 1;
      stack.push([startIndex, farthest], [farthest, endIndex]);
    }
  }
  const result: Point[] = [];
  for (let index = 0; index < points.length; index += 1) {
    if (keep[index] === 1) result.push(points[index]!);
  }
  return result;
}

function simplifyClosed(points: readonly Point[], epsilon: number): Point[] {
  const count = points.length;
  if (count <= 3) return points.slice();
  const anchor = points[0]!;
  let farIndex = 0;
  let farDistanceSq = -1;
  for (let index = 1; index < count; index += 1) {
    const dx = points[index]!.x - anchor.x;
    const dy = points[index]!.y - anchor.y;
    const distanceSq = dx * dx + dy * dy;
    if (distanceSq > farDistanceSq) {
      farDistanceSq = distanceSq;
      farIndex = index;
    }
  }
  if (farIndex <= 0) farIndex = Math.floor(count / 2);
  const chainA = points.slice(0, farIndex + 1);
  const chainB = points.slice(farIndex).concat([anchor]);
  const simplifiedA = rdpOpen(chainA, epsilon);
  const simplifiedB = rdpOpen(chainB, epsilon);
  const combined = simplifiedA.concat(simplifiedB.slice(1, -1));
  if (combined.length >= 3) return combined;
  // A very large epsilon can collapse a closed polygon to two anchors; keep
  // one extreme third vertex so the outline never degenerates.
  let thirdIndex = -1;
  let thirdDistance = -1;
  const farPoint = points[farIndex]!;
  for (let index = 1; index < count; index += 1) {
    if (index === farIndex) continue;
    const distance = pointSegmentDistance(points[index]!, anchor, farPoint);
    if (distance > thirdDistance) {
      thirdDistance = distance;
      thirdIndex = index;
    }
  }
  if (thirdIndex >= 0) return [anchor, farPoint, points[thirdIndex]!];
  return points.slice(0, 3);
}

function augmentToMinimum(points: readonly Point[], minimum: number): Point[] {
  const result = points.slice();
  while (result.length < minimum) {
    let bestIndex = -1;
    let bestLengthSq = -1;
    for (let index = 0; index < result.length; index += 1) {
      const current = result[index]!;
      const next = result[(index + 1) % result.length]!;
      const dx = next.x - current.x;
      const dy = next.y - current.y;
      const lengthSq = dx * dx + dy * dy;
      if (lengthSq > bestLengthSq) {
        bestLengthSq = lengthSq;
        bestIndex = index;
      }
    }
    if (bestIndex < 0 || bestLengthSq <= 1e-9) break;
    const current = result[bestIndex]!;
    const next = result[(bestIndex + 1) % result.length]!;
    result.splice(bestIndex + 1, 0, {
      x: (current.x + next.x) / 2,
      y: (current.y + next.y) / 2,
    });
  }
  return result;
}

function dedupeClosed(points: [number, number][]): [number, number][] {
  const result: [number, number][] = [];
  for (const point of points) {
    const previous = result[result.length - 1];
    if (
      !previous ||
      Math.hypot(point[0] - previous[0], point[1] - previous[1]) >= MIN_VERTEX_SPACING_MM
    ) {
      result.push(point);
    }
  }
  while (result.length > 1) {
    const first = result[0]!;
    const last = result[result.length - 1]!;
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < MIN_VERTEX_SPACING_MM) {
      result.pop();
    } else {
      break;
    }
  }
  return result;
}

function signedArea(points: readonly [number, number][]): number {
  let twice = 0;
  for (let index = 0; index < points.length; index += 1) {
    const [u0, v0] = points[index]!;
    const [u1, v1] = points[(index + 1) % points.length]!;
    twice += u0 * v1 - u1 * v0;
  }
  return twice / 2;
}

/**
 * Trace one RGBA buffer into a simplified closed polygon sized to
 * `targetWidthMm`. Pure and deterministic: no DOM or network access.
 */
export function traceRgbaSilhouette(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: TraceSilhouetteOptions = {},
): TracedSilhouette {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error('Image dimensions must be positive integers.');
  }
  if (!(rgba instanceof Uint8ClampedArray) || rgba.length < width * height * 4) {
    throw new Error('RGBA buffer does not match the image dimensions.');
  }
  const targetWidthMm =
    typeof options.targetWidthMm === 'number' &&
    Number.isFinite(options.targetWidthMm) &&
    options.targetWidthMm > 0
      ? options.targetWidthMm
      : DEFAULT_TARGET_WIDTH_MM;
  const requestedMax =
    typeof options.maxVertices === 'number' && Number.isFinite(options.maxVertices)
      ? Math.floor(options.maxVertices)
      : DEFAULT_MAX_VERTICES;
  const upper = Math.max(3, Math.min(MAX_VERTICES_HARD_LIMIT, Math.min(48, requestedMax)));
  const lower = Math.min(MIN_VERTICES, upper);

  const mask = detectForeground(rgba, width, height);
  const component = largestComponentMask(mask, width, height);
  const contour = traceOuterBoundary(component, width, height);

  let epsilon = 0.5;
  let simplified = simplifyClosed(contour, epsilon);
  let guard = 0;
  while (simplified.length > upper && guard < 64) {
    epsilon *= 1.5;
    simplified = simplifyClosed(contour, epsilon);
    guard += 1;
  }
  if (simplified.length < lower) simplified = augmentToMinimum(simplified, lower);

  let maxY = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const point of simplified) {
    if (point.y > maxY) maxY = point.y;
  }
  const flipped = simplified.map((point) => ({ x: point.x, v: maxY - point.y }));
  for (const point of flipped) {
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
    if (point.v < minV) minV = point.v;
    if (point.v > maxV) maxV = point.v;
  }
  const boundingWidth = maxX - minX;
  const boundingHeight = maxV - minV;
  if (!(boundingWidth > 0) || !(boundingHeight > 0)) throw new Error(FOREGROUND_ERROR);
  const scale = targetWidthMm / boundingWidth;
  let points: [number, number][] = flipped.map((point) => [
    round2((point.x - minX) * scale),
    round2((point.v - minV) * scale),
  ]);
  points = dedupeClosed(points);
  let deduped = points;
  // Re-add collinear vertices on the long edges if deduplication thinned a
  // tiny silhouette below the target minimum, without altering its shape.
  if (deduped.length < lower) {
    const metric = deduped.map(([x, y]) => ({ x, y }));
    const augmented = augmentToMinimum(metric, lower).map(
      (point) => [round2(point.x), round2(point.y)] as [number, number],
    );
    deduped = dedupeClosed(augmented);
  }
  if (deduped.length > MAX_VERTICES_HARD_LIMIT) {
    throw new Error(FOREGROUND_ERROR);
  }
  if (deduped.length < 3) throw new Error(FOREGROUND_ERROR);
  let area = signedArea(deduped);
  if (!(Math.abs(area) >= 0.001)) throw new Error(FOREGROUND_ERROR);
  if (area < 0) {
    deduped = deduped.slice().reverse();
    area = -area;
  }
  const heightMm = round2(boundingHeight * scale);
  if (!(heightMm > 0)) throw new Error(FOREGROUND_ERROR);
  return {
    points: deduped,
    width_mm: round2(targetWidthMm),
    height_mm: heightMm,
  };
}

function sanitizeFilename(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const truncated = Array.from(cleaned).slice(0, 128).join('').trim();
  return truncated.length > 0 ? truncated : 'image.png';
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not read the image file.'));
    image.src = url;
  });
}

interface DecodedImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

async function decodeToImageData(file: File | Blob): Promise<DecodedImage> {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    throw new Error('Image tracing requires a browser canvas.');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await loadImageElement(objectUrl);
    const naturalWidth = image.naturalWidth || image.width || MAX_TRACE_SIDE;
    const naturalHeight = image.naturalHeight || image.height || MAX_TRACE_SIDE;
    if (!(naturalWidth > 0) || !(naturalHeight > 0)) {
      throw new Error('Could not read the image file.');
    }
    const scale = Math.min(1, MAX_TRACE_SIDE / Math.max(naturalWidth, naturalHeight));
    const canvasWidth = Math.max(1, Math.round(naturalWidth * scale));
    const canvasHeight = Math.max(1, Math.round(naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Could not read the image file.');
    context.clearRect(0, 0, canvasWidth, canvasHeight);
    context.drawImage(image, 0, 0, canvasWidth, canvasHeight);
    const imageData = context.getImageData(0, 0, canvasWidth, canvasHeight);
    return { data: imageData.data, width: canvasWidth, height: canvasHeight };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Decode a browser File/Blob (PNG, JPEG, WebP or SVG) on an offscreen canvas
 * (capped at 256 px on its longest side) and trace its silhouette.
 */
export async function traceImageFile(
  file: File | Blob,
  options: TraceImageOptions = {},
): Promise<SilhouetteContext> {
  const explicitName = options.filename?.trim();
  const fileWithName = file as { name?: unknown };
  const sourceName =
    explicitName && explicitName.length > 0
      ? explicitName
      : typeof fileWithName.name === 'string' && fileWithName.name.trim().length > 0
        ? fileWithName.name
        : 'image.png';
  const filename = sanitizeFilename(sourceName);
  const plane: SketchPlane = options.plane ?? 'XZ';
  const decoded = await decodeToImageData(file);
  const traced = traceRgbaSilhouette(decoded.data, decoded.width, decoded.height, {
    targetWidthMm: options.targetWidthMm,
  });
  return {
    filename,
    plane,
    width_mm: traced.width_mm,
    height_mm: traced.height_mm,
    points: traced.points,
  };
}

/**
 * Scale an attached silhouette to a new bounding width and optionally switch
 * its sketch plane without re-uploading or re-tracing the image.
 */
export function rescaleSilhouette(
  context: SilhouetteContext,
  nextWidthMm: number,
  nextPlane?: SketchPlane,
): SilhouetteContext {
  const safeWidth =
    Number.isFinite(nextWidthMm) && nextWidthMm > 0 ? nextWidthMm : context.width_mm;
  const factor =
    context.width_mm > 0 && Number.isFinite(context.width_mm)
      ? safeWidth / context.width_mm
      : 1;
  return {
    filename: context.filename,
    plane: nextPlane ?? context.plane,
    width_mm: round2(safeWidth),
    height_mm: round2(context.height_mm * factor),
    points: context.points.map(([x, y]) => [round2(x * factor), round2(y * factor)]),
  };
}
