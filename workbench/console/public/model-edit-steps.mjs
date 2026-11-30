import {BufferAttribute,Matrix4} from 'three';
import {transformViewportVertices} from './image-move-kernel.mjs';
import {calculateModelNormals,localModelMatrixGeometry} from './uv-selection-geometry.mjs';

const normalWidths=new Map([
  [Float32Array,0],[Float64Array,64],[Int8Array,-8],[Int16Array,-16],[Int32Array,-32],
  [Uint8Array,8],[Uint16Array,16],[Uint32Array,32],[Uint8ClampedArray,1]
]);

export function editedLocalMatrix(inverse,delta,world){
  return new Matrix4().fromArray(localModelMatrixGeometry(inverse.elements,delta.elements,world.elements));
}

export function updateModelVertexNormals(geometry){
  const position=geometry.attributes.position;
  if(!position)return;
  const previous=geometry.attributes.normal;
  const width=previous?normalWidths.get(previous.array?.constructor):0;
  if(width===undefined||previous?.isFloat16BufferAttribute||previous&&previous.count!==position.count){
    geometry.computeVertexNormals();
    return;
  }
  const values=calculateModelNormals(position,geometry.index,width,Boolean(previous?.normalized));
  if(!values){geometry.computeVertexNormals();return;}
  const normal=previous??new BufferAttribute(new Float32Array(values.length),3);
  if(!normal.isInterleavedBufferAttribute&&!normal.normalized&&normal.itemSize===3&&width===0)normal.array.set(values);
  else for(let i=0;i<normal.count;i++)normal.setXYZ(i,values[i*3],values[i*3+1],values[i*3+2]);
  if(!previous)geometry.setAttribute('normal',normal);
  normal.needsUpdate=true;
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
