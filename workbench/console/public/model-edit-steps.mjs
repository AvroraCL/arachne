import {transformViewportVertices} from './image-move-kernel.mjs';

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
