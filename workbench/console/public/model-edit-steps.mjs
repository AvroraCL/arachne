import {Box3,BufferAttribute,Matrix4,Sphere} from 'three';
import {transformViewportVertices,writeViewportVertices} from './image-move-kernel.mjs';
import {applyLocalModelFrames,calculateModelGeometry,modelWorldBoundsGeometry,prepareLocalModelFrames} from './uv-selection-geometry.mjs';
export {captureModelVertexPositions as captureVertexPositions} from './uv-selection-geometry.mjs';

const attributeWidths=new Map([
  [Float32Array,0],[Float64Array,64],[Int8Array,-8],[Int16Array,-16],[Int32Array,-32],
  [Uint8Array,8],[Uint16Array,16],[Uint32Array,32],[Uint8ClampedArray,1]
]);

function attributeBits(attribute){
  if(attribute.isFloat16BufferAttribute||attribute.itemSize<3)return;
  if(attribute.isInterleavedBufferAttribute&&attribute.offset+3>attribute.data.stride)return;
  const bits=attributeWidths.get(attribute.array?.constructor);
  if(attribute.normalized&&(bits===1||bits===64))return;
  return bits;
}

const identity=new Matrix4();

export function captureModelFrames(entries){
  return {entries,frames:prepareLocalModelFrames(entries,identity),matrices:new Float64Array(entries.length*16)};
}

export function applyModelFrameMatrices({frames,matrices},delta){
  return applyLocalModelFrames(frames,delta,matrices);
}

export function rebuildModelGeometry(geometry,{normals=false,bounds=true,sphere=bounds}={}){
  const position=geometry.attributes.position;
  const previous=geometry.attributes.normal;
  const bits=previous?attributeWidths.get(previous.array?.constructor):0;
  const morphs=geometry.morphAttributes.position??[];
  const readable=position&&!position.isGLBufferAttribute;
  const normal=normals&&bits!==undefined&&!previous?.isFloat16BufferAttribute&&(!previous||previous.count===position?.count)
    ?{bits,normalized:Boolean(previous?.normalized)}:null;
  const localBounds=bounds&&Boolean(readable)&&morphs.every(attribute=>!attribute.isGLBufferAttribute);
  const result=readable?calculateModelGeometry(position,geometry.index,localBounds?morphs:[],
    {relative:geometry.morphTargetsRelative,bounds:localBounds,sphere,normal}):{};
  if(result.bounds){
    const values=result.bounds,box=geometry.boundingBox??=new Box3();
    box.min.fromArray(values);box.max.fromArray(values,3);
    if(sphere){
      const boundSphere=geometry.boundingSphere??=new Sphere();
      boundSphere.center.fromArray(values,6);boundSphere.radius=values[9];
    }
  }else if(bounds){
    geometry.computeBoundingBox();
    if(sphere)geometry.computeBoundingSphere();
  }
  if(!normals)return;
  const values=result.normals;
  if(!values){geometry.computeVertexNormals();return;}
  const output=previous??new BufferAttribute(new Float32Array(values.length),3);
  if(!output.isInterleavedBufferAttribute&&!output.normalized&&output.itemSize===3&&bits===0)output.array.set(values);
  else if(!writeViewportVertices(values,output,null,attributeBits(output)))
    for(let i=0;i<output.count;i++)output.setXYZ(i,values[i*3],values[i*3+1],values[i*3+2]);
  if(!previous)geometry.setAttribute('normal',output);
  output.needsUpdate=true;
}

export function updateModelWorldBounds(objects,bounds,previousParts){
  const parts=[];
  for(const object of objects){
    if(!object.geometry)continue;
    const owner='boundingBox' in object?object:object.geometry;
    if(!owner.boundingBox){
      if(owner===object)owner.computeBoundingBox();
      else rebuildModelGeometry(owner,{sphere:false});
    }
    parts.push({local:owner.boundingBox,matrix:object.matrixWorld});
  }
  return modelWorldBoundsGeometry(parts,bounds,previousParts);
}

function setVertexPositions(attribute,vertices,positions){
  for (let i = 0; i < vertices.length; i++) {
    const offset = i * 3;
    attribute.setXYZ(vertices[i], positions[offset], positions[offset+1], positions[offset+2]);
  }
}

export function writeVertexPositions(attribute, {vertices, positions}) {
  if(!writeViewportVertices(positions,attribute,vertices,attributeBits(attribute)))
    setVertexPositions(attribute,vertices,positions);
  attribute.needsUpdate = true;
}

export function transformVertexPositions(attribute,vertices,from,matrix,bounds) {
  const bits=attributeBits(attribute);
  // Per-drag integer re-encoding and span copies cost more than Three.js
  // writeback. Saved vertex batches still share the packed encoder.
  const packed=bits===0||bits===64?bits:undefined;
  const positions=transformViewportVertices(from,attribute,vertices,packed,matrix,bounds);
  if(positions)setVertexPositions(attribute,vertices,positions);
  attribute.needsUpdate = true;
}
