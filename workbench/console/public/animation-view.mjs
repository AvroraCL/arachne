import * as T from 'three';
import {withSkin} from './animation-skin.mjs';

export const packCamera=c=>[...c.eye,...c.target,...c.up,c.fov,c.orthoHeight,Number(c.projection==='orthographic')];
export function unpackCamera(v){
  return {eye:v.slice(0,3),target:v.slice(3,6),up:v.slice(6,9),fov:v[9],orthoHeight:v[10],projection:v[11]?'orthographic':'perspective'};
}

export function animatedLights(lighting,pose){
  if(lighting?.preset!=='custom'||!pose?.some(p=>p.kind==='light'))return lighting;
  return {...lighting,lights:lighting.lights.map(l=>{
    const v=pose.find(p=>p.kind==='light'&&p.target===l.id)?.values;
    return v?{...l,position:v.slice(0,3),intensity:v[3]}:l;
  })};
}

// Construct world-space deltas about the unanimated pivots. No transform
// is ever written back to a modeling command, GLB, or the selection history.
export function drawPose(root,materials,bounds,pose,draw,shading,gpu){
  if(!root||!pose?.length)return draw();
  return withSkin(root,pose,()=>drawObjects(root,materials,bounds,pose,draw),shading,gpu);
}
function objectMap(root){
  const objects=new Map();
  root.updateMatrixWorld(true);
  objects.set('*',root);
  root.traverse(n=>{
    const o=n.userData.original||n;
    if(n.userData.modelingId!=null||o.userData.modelingObject!=null)objects.set(o.userData.modelingLabel||n.name,n);
  });
  return objects;
}

function objectDeltas(objects,bounds,changes){
  const root=objects.get('*'),delta=new Map();
  const world=name=>{
    if(delta.has(name))return delta.get(name);
    const item=changes.get(name),node=objects.get(name);
    if(!item||!node)return new T.Matrix4();
    const {v,parent}=item;
    const pivot=node===root?bounds.getCenter(new T.Vector3()):new T.Vector3().setFromMatrixPosition(node.matrixWorld);
    const d=Math.PI/180;
    const mat=new T.Matrix4().compose(pivot.clone().add(new T.Vector3(v[0],v[2],-v[1])),
      new T.Quaternion().setFromEuler(new T.Euler(v[3]*d,v[5]*d,-v[4]*d,'YZX')),new T.Vector3(v[6],v[8],v[7]));
    mat.multiply(new T.Matrix4().makeTranslation(-pivot.x,-pivot.y,-pivot.z));
    if(parent&&parent!==name&&parent!=='*'&&name!=='*')mat.premultiply(world(parent));
    delta.set(name,mat);
    return mat;
  };
  for(const name of changes.keys())world(name);
  return delta;
}

function objectChain(root,node,names){
  const chain=[];
  for(let item=node;item;item=item.parent){
    if(names.has(item))chain.push(names.get(item));
    if(item===root)break;
  }
  return chain;
}

function poseDeltas(objects,bounds,pose){
  const changes=new Map();
  for(const {kind,target,values:v,parent} of pose){
    if(kind==='object')changes.set(target,{v,parent});
  }
  return objectDeltas(objects,bounds,changes);
}

function applyChain(result,chain,delta){
  for(const name of chain)if(delta.has(name))result.premultiply(delta.get(name));
  return result;
}

// Bind coordinates already contain the rest transform. Apply only the
// animated delta, once per bound object even on rigs with hundreds of bones.
export function rigOffsets(root,bounds,pose){
  const identity=new T.Matrix4();
  if(!pose.some(p=>p.kind==='object'))return ()=>identity;
  const objects=objectMap(root),delta=poseDeltas(objects,bounds,pose);
  const names=new Map([...objects].map(([name,item])=>[item,name]));
  const cache=new Map();
  return name=>{
    if(!objects.has(name))return delta.get('*')||identity;
    if(!cache.has(name)){
      const chain=objectChain(root,objects.get(name),names);
      cache.set(name,applyChain(new T.Matrix4(),chain,delta));
    }
    return cache.get(name);
  };
}

// For trajectory queries compute only the cumulative transform of one node.
// No mutation, reskinning or traversal of the whole scene per time sample.
export function sampleObjectMatrices(root,node,bounds,poses){
  const objects=objectMap(root);
  const names=new Map([...objects].map(([name,item])=>[item,name]));
  const chain=objectChain(root,node,names);
  return poses.map(pose=>{
    const delta=poseDeltas(objects,bounds,pose);
    return applyChain(node.matrixWorld.clone(),chain,delta).toArray();
  });
}

function drawObjects(root,materials,bounds,pose,draw){
  const saved=[],pbr=[],changes=new Map();
  try{
    for(const {kind,target,values:v,parent} of pose){
      if(kind==='object')changes.set(target,{v,parent});
      if(kind==='material')for(const m of materials.get(target)||[]){
        if(!('roughness' in m))continue;
        pbr.push([m,m.roughness,m.metalness]);
        m.roughness=v[0];m.metalness=v[1];
      }
    }
    if(!changes.size)return draw();
    const objects=objectMap(root);
    const delta=objectDeltas(objects,bounds,changes);
    for(const [name,mat] of delta){
      const node=objects.get(name);
      const base=node.parent?.matrixWorld||new T.Matrix4();
      saved.push([node,node.matrix.clone(),node.matrixAutoUpdate]);
      node.matrixAutoUpdate=false;
      node.matrix.premultiply(base).premultiply(mat).premultiply(base.clone().invert());
      node.matrixWorldNeedsUpdate=true;
    }
    return draw();
  }finally{
    for(const [n,local,automatic] of saved){n.matrix.copy(local);n.matrixAutoUpdate=automatic;n.matrixWorldNeedsUpdate=true;}
    if(saved.length)root.updateMatrixWorld(true);
    for(const [m,r,t] of pbr){m.roughness=r;m.metalness=t;}
  }
}
