import {Vector3} from 'three';
import {smoothModelVertices} from './image-move-kernel.mjs';

export function smoothSelectedVertices(primitives, selected, {factor, iterations, axes, keepBoundary}) {
  if (!Number.isFinite(factor) || factor <= 0 || factor > 1 ||
      !Number.isInteger(iterations) || iterations < 1 || iterations > 20 ||
      axes.length !== 3 || !axes.some(Boolean)) throw Error('请输入有效的平滑参数并选择至少一个轴');
  const slots = new Map(), ids = [], positions = [], triangles = [], edges = [];
  for (const {geometry, topology} of primitives) {
    const {vertices, faces} = topology;
    if (!faces) throw Error('原拓扑未就绪，请重新打开工程后重试');
    const attribute = geometry.attributes.position;
    const slot = vertex => {
      const id = vertices[vertex];
      let row = slots.get(id);
      if (row === undefined) {
        row = ids.length;
        ids.push(id);
        slots.set(id, row);
        positions.push(attribute.getX(vertex), attribute.getY(vertex), attribute.getZ(vertex));
      }
      return row;
    };
    for (const {triangles: indices, edges: boundary} of faces.values()) {
      let touchesSelection = false;
      for (let index = 0; index < indices.length; index += 3) {
        const a = indices[index], b = indices[index+1], c = indices[index+2];
        if (!selected.has(vertices[a]) && !selected.has(vertices[b]) && !selected.has(vertices[c])) continue;
        touchesSelection = true;
        triangles.push(slot(a), slot(b), slot(c));
      }
      if (touchesSelection) for (let i = 0; i < boundary.length; i += 2) {
        const a = vertices[boundary[i]], b = vertices[boundary[i+1]];
        if (a !== b && (selected.has(a) || selected.has(b))) edges.push(a, b);
      }
    }
  }
  const result = new Map();
  if (!edges.length) return result;
  for (let i = 0; i < edges.length; i++) {
    const row = slots.get(edges[i]);
    if (row === undefined) throw Error('原拓扑的面与边不一致，请重新打开工程');
    edges[i] = row;
  }
  const mask = Uint8Array.from(ids, id => selected.has(id));
  const values = smoothModelVertices(positions, mask, edges, triangles, {factor, iterations, axes, keepBoundary});
  for (const id of selected) {
    const row = slots.get(id);
    if (row === undefined) continue;
    const index = row*3, x = values[index], y = values[index+1], z = values[index+2];
    if (x !== positions[index] || y !== positions[index+1] || z !== positions[index+2])
      result.set(id, new Vector3(x, y, z));
  }
  return result;
}
