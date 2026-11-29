import {transformViewportVertices} from './image-move-kernel.mjs';

export function modelStepForSource(step, resolve) {
  const targets = new Map();
  const positions = step.type === 'vertexPositions';
  for (const target of step.targets) {
    const resolved = resolve(target);
    if (!resolved?.object) throw Error('建模命令与原模型绑定不一致');
    const {object, vertices} = resolved;
    if (!vertices) {
      if (targets.get(object)?.points) throw Error('建模命令同时修改同一物体和网格');
      targets.set(object, {object});
      continue;
    }
    if (!targets.has(object)) targets.set(object, {object, points: new Map()});
    const points = targets.get(object).points;
    if (!points) throw Error('建模命令同时修改同一物体和网格');
    vertices.forEach((id, index) => {
      if (!Number.isSafeInteger(id) || id < 0) throw Error('建模命令与原拓扑绑定不一致');
      const xyz = positions ? target.positions.slice(index * 3, index * 3 + 3) : null;
      const previous = points.get(id);
      if (previous && previous.some((value, axis) => value !== xyz[axis]))
        throw Error('原 UV 接缝顶点必须保持一致');
      points.set(id, xyz);
    });
  }
  const result = [...targets.values()].map(({object, points}) => {
    if (!points) return {object};
    const vertices = [...points.keys()];
    return positions ? {object, vertices, positions: [...points.values()].flat()} : {object, vertices};
  });
  return positions ? {type: step.type, targets: result} : {matrix: step.matrix, targets: result};
}

export function writeVertexPositions(attribute, {vertices, positions}) {
  for (let i = 0; i < vertices.length; i++) {
    const offset = i * 3;
    attribute.setXYZ(vertices[i], positions[offset], positions[offset+1], positions[offset+2]);
  }
  attribute.needsUpdate = true;
}

export function captureVertexPositions(attribute,vertices) {
  const positions = new Float64Array(vertices.length*3);
  for (let i = 0; i < vertices.length; i++) {
    const offset = i * 3, vertex = vertices[i];
    positions[offset] = attribute.getX(vertex);
    positions[offset+1] = attribute.getY(vertex);
    positions[offset+2] = attribute.getZ(vertex);
  }
  return positions;
}

export function transformVertexPositions(attribute,vertices,from,matrix,bounds) {
  // Dense selections amortize a bulk copy of the packed float buffer.
  const packed = !attribute.isInterleavedBufferAttribute && !attribute.normalized && attribute.itemSize===3 &&
    attribute.array instanceof Float32Array && vertices.length*2>=attribute.count ? attribute.array : null;
  const positions = transformViewportVertices(from,matrix,bounds,vertices,packed);
  if (positions) writeVertexPositions(attribute,{vertices,positions});
  else attribute.needsUpdate = true;
}
