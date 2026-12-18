import {Box3,BufferAttribute,BufferGeometry,Matrix4,Sphere} from 'three';
import {transformViewportVertices,writeViewportVertices} from './image-move-kernel.mjs';
import {modelAttributeFormat,modelAttributeWidths} from './model-attribute.mjs';
import {applyLocalModelFrames,calculateModelGeometry,modelWorldBoundsGeometry,openViewportWorldBounds,prepareLocalModelFrames} from './uv-selection-geometry.mjs';
export {captureModelVertexPositions as captureVertexPositions} from './uv-selection-geometry.mjs';

const identity=new Matrix4();

export function captureModelFrames(entries){
  return {entries,frames:prepareLocalModelFrames(entries,identity),matrices:new Float64Array(entries.length*16)};
}

export function indexedModelOverlay(mesh,indices){
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',mesh.geometry.attributes.position);
  geometry.setIndex(new BufferAttribute(indices,1));
  geometry.boundingSphere=mesh.geometry.boundingSphere??new Sphere();
  return geometry;
}

export function disposeIndexedModelOverlay(geometry){
  // The mesh still owns this attribute and its GPU buffer.
  geometry.deleteAttribute('position');
  geometry.dispose();
}

export function applyModelFrameMatrices({frames,matrices},delta){
  return applyLocalModelFrames(frames,delta,matrices);
}

export function rebuildModelGeometry(geometry,{normals=false,bounds=true,sphere=bounds}={}){
  const position=geometry.attributes.position;
  const previous=geometry.attributes.normal;
  const bits=previous?modelAttributeWidths.get(previous.array?.constructor):0;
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
  else if(!writeViewportVertices(values,modelAttributeFormat(output),null))
    for(let i=0;i<output.count;i++)output.setXYZ(i,values[i*3],values[i*3+1],values[i*3+2]);
  if(!previous)geometry.setAttribute('normal',output);
  output.needsUpdate=true;
}

function localModelBounds(object){
  const owner='boundingBox' in object?object:object.geometry;
  if(!owner.boundingBox){
    if(owner===object)owner.computeBoundingBox();
    else rebuildModelGeometry(owner,{sphere:false});
  }
  return owner.boundingBox;
}

export function updateModelWorldBounds(objects,bounds,previousParts){
  const parts=[];
  for(const object of objects)
    if(object.geometry)parts.push({local:localModelBounds(object),matrix:object.matrixWorld});
  return modelWorldBoundsGeometry(parts,bounds,previousParts);
}

export function createViewportBounds(root,bounds){
  const meshes=[],indices=new Map();
  root.traverse(node=>{
    if(node.isMesh){indices.set(node,meshes.length);meshes.push(node);}
  });
  const state=openViewportWorldBounds(meshes.length);
  const part=node=>({index:indices.get(node),local:localModelBounds(node),matrix:node.matrixWorld});
  let posed,poseBox;
  return {
    update(changed){
      let selected=meshes;
      if(changed){
        const affected=new Set();
        for(const node of changed){
          node.updateWorldMatrix(true,true);
          node.traverse(part=>{if(indices.has(part))affected.add(part);});
        }
        selected=[...affected];
      }else root.updateWorldMatrix(true,true);
      state.update(selected.map(part),bounds);
    },
    // Sample while drawPose has installed transient meshes and matrices. Keep
    // edit bounds and pivots intact, even when only the export camera moves.
    capturePose(){
      posed??=openViewportWorldBounds(meshes.length);
      root.updateWorldMatrix(true,true);
      posed.update(meshes.map(part),poseBox??=new Box3());
      return posed.depth;
    },
    depth:state.depth,
    dispose(){posed?.dispose();state.dispose();}
  };
}

function setVertexPositions(attribute,vertices,positions){
  for (let i = 0; i < vertices.length; i++) {
    const offset = i * 3;
    attribute.setXYZ(vertices[i], positions[offset], positions[offset+1], positions[offset+2]);
  }
}

export function writeVertexPositions(attribute, {vertices, positions}) {
  if(!writeViewportVertices(positions,modelAttributeFormat(attribute),vertices))
    setVertexPositions(attribute,vertices,positions);
  attribute.needsUpdate = true;
}

export function transformVertexPositions(attribute,vertices,from,matrix,bounds) {
  const format=modelAttributeFormat(attribute);
  // Per-drag integer re-encoding and span copies cost more than Three.js
  // writeback. Saved vertex batches still share the packed encoder.
  const packed=format?.bits===0||format?.bits===64?format:undefined;
  const positions=transformViewportVertices(from,packed,vertices,matrix,bounds);
  if(positions)setVertexPositions(attribute,vertices,positions);
  attribute.needsUpdate = true;
}
