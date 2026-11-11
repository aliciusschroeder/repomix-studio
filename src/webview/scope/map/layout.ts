// Squarified treemap layout (Bruls, Huizing, van Wijk) and the hierarchical cell list the map renders.
// Pure functions: no DOM, so they are unit-tested and timed on their own.
import { KIND_DIR, KIND_FILE, type UniverseData } from '../../../shared/model';
import type { EntryWeights, Structure } from '../../state/insights';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Lays out `values` (positive, sorted largest first) in `rect`. Returns x, y, w, h per value in one flat
 * array. Areas are proportional to the values and the rectangles tile `rect` exactly.
 */
export function squarify(values: ArrayLike<number>, rect: Rect): Float64Array {
  const n = values.length;
  const out = new Float64Array(n * 4);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += values[i] as number;
  if (n === 0 || sum <= 0 || rect.w <= 0 || rect.h <= 0) return out;
  const scale = (rect.w * rect.h) / sum;
  let { x, y, w, h } = rect;
  let start = 0;
  while (start < n) {
    const side = Math.min(w, h);
    // Grow the row while the worst aspect ratio improves.
    let rowSum = 0;
    let rowMin = Infinity;
    let rowMax = 0;
    let end = start;
    let worst = Infinity;
    while (end < n) {
      const a = (values[end] as number) * scale;
      const s = rowSum + a;
      const mn = Math.min(rowMin, a);
      const mx = Math.max(rowMax, a);
      const s2 = s * s;
      const side2 = side * side;
      const ratio = Math.max((side2 * mx) / s2, s2 / (side2 * mn));
      if (end > start && ratio > worst) break;
      worst = ratio;
      rowSum = s;
      rowMin = mn;
      rowMax = mx;
      end++;
    }
    // Place the row along the shorter side.
    const thickness = rowSum / side;
    let offset = 0;
    const horizontal = w >= h; // row is a column on the left when the rect is wide
    for (let i = start; i < end; i++) {
      const a = (values[i] as number) * scale;
      const length = thickness > 0 ? a / thickness : 0;
      const k = i * 4;
      if (horizontal) {
        out[k] = x;
        out[k + 1] = y + offset;
        out[k + 2] = thickness;
        out[k + 3] = length;
      } else {
        out[k] = x + offset;
        out[k + 1] = y;
        out[k + 2] = length;
        out[k + 3] = thickness;
      }
      offset += length;
    }
    if (horizontal) {
      x += thickness;
      w = Math.max(0, w - thickness);
    } else {
      y += thickness;
      h = Math.max(0, h - thickness);
    }
    start = end;
  }
  return out;
}

export const CELL_FILE = 0;
/** A folder drawn as one block (too small to open up, or over the cell budget). */
export const CELL_DIR = 1;
/** The merged small files (and tiny folders) of one folder. */
export const CELL_REST = 2;
/** A folder that shows its content: a label strip on top, children below. */
export const CELL_GROUP = 3;

export interface Cell {
  kind: number;
  /** Universe index (for rest cells: the folder whose small items merged, -1 at the root). */
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
  tokens: number;
  /** Files in scope inside the cell. */
  files: number;
  /** Number of merged entries (rest cells). */
  members: number;
  depth: number;
}

export interface MapInput {
  universe: UniverseData;
  structure: Structure;
  weights: EntryWeights;
  /** Folder shown as the whole map; -1 = root. */
  zoom: number;
  width: number;
  height: number;
  /** Upper bound for the number of cells. */
  maxCells?: number;
}

export const MAX_CELLS = 1500;
/** Height of a group's label strip. */
export const LABEL_H = 18;
const PAD = 1;
const MIN_GROUP_W = 48;
const MIN_GROUP_H = LABEL_H + 22;

/**
 * Cells for the map, in drawing order (a group comes before its children). Items whose area would fall under
 * the budget's share of the map merge into one `n smaller files` cell per folder, which bounds the cell count
 * no matter how many files the folder holds.
 */
export function layoutMap(input: MapInput): Cell[] {
  const { universe, structure, weights, zoom, width, height } = input;
  const maxCells = input.maxCells ?? MAX_CELLS;
  const cells: Cell[] = [];
  if (width <= 0 || height <= 0) return cells;
  const total = zoom >= 0 ? (weights.tokens[zoom] as number) : weights.total;
  if (!(total > 0)) return cells;
  const { kinds } = universe;
  const { end } = structure;
  const tokens = weights.tokens;
  // A cell smaller than this is not worth drawing on its own; also caps the number of cells.
  const minArea = Math.max(64, (width * height) / (maxCells * 0.8));

  const visit = (dir: number, rect: Rect, depth: number) => {
    const first = dir >= 0 ? dir + 1 : 0;
    const last = dir >= 0 ? (end[dir] as number) : kinds.length;
    const kids: number[] = [];
    let sum = 0;
    for (let j = first; j < last; j = end[j] as number) {
      const t = tokens[j] as number;
      if (t > 0 && (kinds[j] === KIND_FILE || kinds[j] === KIND_DIR)) {
        kids.push(j);
        sum += t;
      }
    }
    if (kids.length === 0 || sum <= 0) return;
    kids.sort((a, b) => (tokens[b] as number) - (tokens[a] as number) || a - b);
    const scale = (rect.w * rect.h) / sum;
    // Keep the large ones; merge the tail once items get too small to read.
    let keep = kids.length;
    while (keep > 0 && (tokens[kids[keep - 1] as number] as number) * scale < minArea) keep--;
    if (cells.length + keep > maxCells) keep = Math.max(0, maxCells - cells.length - 1);
    let restTokens = 0;
    let restFiles = 0;
    for (let k = keep; k < kids.length; k++) {
      const j = kids[k] as number;
      restTokens += tokens[j] as number;
      restFiles += weights.files[j] as number;
    }
    // A tail of one item is just that item.
    if (kids.length - keep === 1) {
      keep++;
      restTokens = 0;
    }
    const items = kids.slice(0, keep);
    const values: number[] = items.map((j) => tokens[j] as number);
    let restAt = -1;
    if (restTokens > 0) {
      // Insert the rest by size so the layout stays sorted.
      restAt = values.findIndex((v) => v < restTokens);
      if (restAt < 0) restAt = values.length;
      values.splice(restAt, 0, restTokens);
      items.splice(restAt, 0, -1);
    }
    const rects = squarify(values, rect);
    for (let k = 0; k < items.length; k++) {
      const x = rects[k * 4] as number;
      const y = rects[k * 4 + 1] as number;
      const w = rects[k * 4 + 2] as number;
      const h = rects[k * 4 + 3] as number;
      const j = items[k] as number;
      if (j < 0) {
        cells.push({
          kind: CELL_REST,
          index: dir,
          x,
          y,
          w,
          h,
          tokens: restTokens,
          files: restFiles,
          members: kids.length - keep,
          depth,
        });
        continue;
      }
      const base = {
        index: j,
        x,
        y,
        w,
        h,
        tokens: tokens[j] as number,
        files: weights.files[j] as number,
        members: 1,
        depth,
      };
      if (kinds[j] === KIND_FILE) {
        cells.push({ kind: CELL_FILE, ...base });
      } else if (w >= MIN_GROUP_W && h >= MIN_GROUP_H && cells.length < maxCells - 2) {
        cells.push({ kind: CELL_GROUP, ...base });
        visit(j, { x: x + PAD, y: y + LABEL_H, w: w - 2 * PAD, h: h - LABEL_H - PAD }, depth + 1);
      } else {
        cells.push({ kind: CELL_DIR, ...base });
      }
    }
  };
  visit(zoom, { x: 0, y: 0, w: width, h: height }, 0);
  return cells;
}
