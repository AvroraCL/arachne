import {documentClip} from './image-document-size.mjs';
import {selectionPixelAxes} from './uv-selection-geometry.mjs';

// The ruler stores pixels from the visible board's top left. Snap targets
// and old move-tool guides use the normalized edit grid (including margins).
export function guideSpace(doc) {
  const clip = documentClip(doc);
  const axes = selectionPixelAxes({canvasRect: clip, canvasSize: [doc.width, doc.height]});
  return {
    pixels: (i, value) => (value - clip[i]) * axes[i],
    grid: (i, pixels) => clip[i] + pixels / axes[i],
  };
}

export function insertGuide(list, axis, pos) {
  if (!Number.isFinite(pos) || list.some(row => row.axis === axis && Math.abs(row.pos - pos) < 1e-8)) return false;
  list.push({id: crypto.randomUUID(), axis, pos});
  return true;
}

export function boardGuides(saved, legacy) {
  const boards = new Map();
  for (const [id, list] of Object.entries(saved ?? {})) {
    if (!Array.isArray(list)) continue;
    const clean = list.filter(g => g && (g.axis === 'h' || g.axis === 'v') && Number.isFinite(g.pos))
      .map(g => ({id: g.id || crypto.randomUUID(), axis: g.axis, pos: g.pos}));
    if (clean.length) boards.set(id, clean);
  }

  function list(id, doc, create = false) {
    if (!id || !doc) return [];
    const rows = boards.get(id) ?? [];
    if (legacy) {
      // Older workspaces kept one list for all documents. Assign it once
      // to the restored board, never again to unrelated or new boards.
      const space = guideSpace(doc);
      for (const [i, key] of ['x', 'y'].entries()) {
        for (const grid of Array.isArray(legacy[key]) ? legacy[key] : []) {
          if (Number.isFinite(grid) && grid >= 0 && grid <= 1)
            insertGuide(rows, i ? 'h' : 'v', space.pixels(i, grid));
        }
      }
      legacy = null;
    }
    if (rows.length || create) boards.set(id, rows);
    return rows;
  }
  return {
    list,
    snap(id, doc) {
      const guides = {x: [], y: []};
      const rows = list(id, doc);
      if (rows.length) {
        const space = guideSpace(doc);
        for (const {axis, pos} of rows) {
          if (axis === 'v') guides.x.push(space.grid(0, pos));
          else guides.y.push(space.grid(1, pos));
        }
      }
      return guides;
    },
    serialize() {
      return Object.fromEntries(Array.from(boards).filter(([, rows]) => rows.length)
        .map(([id, rows]) => [id, rows.map(({id, axis, pos}) => ({id, axis, pos}))]));
    },
  };
}

// Keep each line parallel to the correct document axis even after a view
// rotation or mirror. Cover the viewport without a huge offscreen element.
export function guideLine(m, guide) {
  const horizontal = guide.axis === 'h';
  const [x, y] = m.p00;
  const [tx, ty] = horizontal ? m.p10 : m.p01;
  const [nx, ny] = horizontal ? m.p01 : m.p10;
  const t = guide.pos / (horizontal ? m.height : m.width);
  const length = Math.hypot(tx - x, ty - y);
  if (!length) return null;
  const dx = (tx - x) / length, dy = (ty - y) / length;
  const cx = m.rect.width / 2, cy = m.rect.height / 2;
  const offset = (x + t * (nx - x) - cx) * -dy + (y + t * (ny - y) - cy) * dx;
  if (Math.abs(offset) > cx * Math.abs(dy) + cy * Math.abs(dx) + 4) return null;
  return {
    x: cx - offset * dy, y: cy + offset * dx,
    angle: Math.atan2(dy, dx) - (horizontal ? 0 : Math.PI / 2),
    length: Math.hypot(m.rect.width, m.rect.height) + 8,
  };
}
