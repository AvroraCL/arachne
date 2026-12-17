import * as T from 'three';
import {owner} from './animation-skin.mjs';

const yUp=([x,y,z])=>[x,z,-y];
const xyz=(a,b)=>a.map((v,i)=>v-b[i]);

// Collect bind geometry without mutating the displayed model. Match the per-object
// vertex numbering used by vertexBrush, including multi-primitive GLBs.
export function bindData(root,clip){
  const meshes=[],offsets=new Map(),pivots=new Map();
  root.updateMatrixWorld(true);
  pivots.set('*',new T.Box3().setFromObject(root).getCenter(new T.Vector3()));
  root.traverse(m=>{
    if(!m.isMesh||!m.geometry.attributes.position)return;
    const name=owner(m);
    if(!name)return;
    let o=m;
    while(o.parent&&owner(o.parent)===name)o=o.parent;
    pivots.set(name,o.getWorldPosition(new T.Vector3()));
    const g=m.geometry,a=g.attributes.position,offset=offsets.get(name)||0;
    const bones=(clip.bones||[]).flatMap(b=>b.object===name?[b]:Object.hasOwn(b.bindings??{},name)?[{id:b.id,...b.bindings[name]}]:[]);
    const shapes=(clip.shapes||[]).filter(b=>b.object===name);
    const item={name,positions:[],indices:g.index?Array.from(g.index.array):Array.from({length:a.count},(_,i)=>i),
      uv:[],normal:[],weights:[],shapes:shapes.map(b=>({name:b.name,id:b.id,delta:[]}))};
    const normal=new T.Matrix3().getNormalMatrix(m.matrixWorld),linear=new T.Matrix3().setFromMatrix4(m.matrixWorld);
    const p=new T.Vector3();
    for(let i=0;i<a.count;i++){
      const j=i+offset;
      item.positions.push(...p.fromBufferAttribute(a,i).applyMatrix4(m.matrixWorld).toArray());
      if(g.attributes.uv)item.uv.push(g.attributes.uv.getX(i),g.attributes.uv.getY(i));
      if(g.attributes.normal)item.normal.push(...p.fromBufferAttribute(g.attributes.normal,i).applyNormalMatrix(normal).toArray());
      shapes.forEach((b,k)=>item.shapes[k].delta.push(...p.fromArray(b.deltas?.[j]||[0,0,0]).applyMatrix3(linear).toArray()));
      if(bones.length){
        const pairs=bones.map(b=>[b.id,b.weights?.[j]??b.weight]).filter(([,w])=>w>0);
        const sum=pairs.reduce((s,[,w])=>s+w,0);
        if(sum<1-1e-8)pairs.push([null,1-sum]);
        item.weights.push(pairs.map(([id,w])=>[id,w/Math.max(1,sum)]));
      }
    }
    if(m.matrixWorld.determinant()<0)for(let i=0;i<item.indices.length;i+=3)
      [item.indices[i],item.indices[i+1]]=[item.indices[i+1],item.indices[i]];
    offsets.set(name,offset+a.count);meshes.push(item);
  });
  for(const b of [...clip.bones||[],...clip.shapes||[]])if(!offsets.has(b.object))throw Error('未找到绑定物体 · '+b.object);
  for(const b of clip.bones||[])for(const target of Object.keys(b.bindings||{})){
    if(!offsets.has(target))throw Error('未找到权重网格 '+target);
  }
  if(!meshes.length)throw Error('没有可交付的网格');
  return {meshes,pivots};
}

export function prepareRig(data,clip,rows,shapeValues){
  const {meshes,pivots}=data;
  const joints=new Map(),objects=new Map();
  for(const b of clip.bones||[]){
    const row=rows.get('bone/'+b.id);
    const head=yUp(b.head),parent=joints.get(b.parent);
    row.bind=head;row.parent=parent;
    row.rest=xyz(head,parent?.bind||[0,0,0]);
    joints.set(b.id,row);
  }
  if(meshes.some(m=>m.weights.some(row=>row.some(([id])=>id===null)))){
    const rest={name:'Arachne_Bind',bind:[0,0,0],rest:[0,0,0],translation:[],rotation:[],scale:[]};
    joints.set(null,rest);rows.set('rest',rest);
  }
  for(const track of clip.tracks)if(track.kind==='object'){
    const r=rows.get('object/'+track.target),p=pivots.get(track.target);
    if(!p||!r)continue;
    objects.set(track.target,r);
    r.pivot=p;
  }
  for(const t of clip.tracks)if(t.kind==='object'&&objects.has(t.target)&&t.target!=='*')
    objects.get(t.target).parent=objects.get(t.parent)||objects.get('*');
  const root=objects.get('*');
  const parents=new Map();
  for(const m of meshes){
    m.parent=objects.get(m.name)||root;
    for(const shape of m.shapes)shape.values=shapeValues.get(shape.id);
    for(const pair of m.weights)for(const [id] of pair){
      let joint=joints.get(id);while(joint.parent?.bind)joint=joint.parent;
      if(parents.has(joint)&&parents.get(joint)!==m.parent)throw Error('共享骨架的零件存在独立物体变换，请先将变换烘焙到骨骼');
      parents.set(joint,m.parent);
    }
  }
  for(const j of joints.values())if(!j.parent)j.parent=parents.get(j)||root;
  return {meshes,joints};
}

// The hierarchy stays fixed across clips. Only the sampled arrays change.
export function applyRigOffsets(rows){
  for(const r of rows){
    if(r.rest)for(let i=0;i<r.translation.length;i++)r.translation[i]+=r.rest[i%3];
    const p=r.pivot;
    if(!p)continue;
    // Convert pivot-relative translation to a world-space transform offset.
    for(let j=0;j<r.translation.length;j+=3){
      const d=p.clone().multiply(new T.Vector3().fromArray(r.scale,j)).applyQuaternion(new T.Quaternion().fromArray(r.rotation,j/3*4));
      p.clone().sub(d).toArray().forEach((x,i)=>r.translation[j+i]+=x);
    }
  }
}

export function addGltfMeshes(json,rows,rig,add){
  const morphs=new Map();
  const {nodes,meshes,skins}=json;
  const link=(i,parent)=>{if(parent)(nodes[rows.indexOf(parent)].children??=[]).push(i);else json.scenes[0].nodes.push(i);};
  rows.forEach((r,i)=>{if(r.rest)nodes[i].translation=r.rest;link(i,r.parent);});
  for(const m of rig.meshes){
    const node={name:m.name,mesh:meshes.length},i=nodes.push(node)-1;
    const attrs={POSITION:add(m.positions,'VEC3',5126,true)};
    if(m.normal.length)attrs.NORMAL=add(m.normal,'VEC3');
    if(m.uv.length)attrs.TEXCOORD_0=add(m.uv,'VEC2');
    const primitive={attributes:attrs,indices:add(m.indices,'SCALAR',5125)};
    const mesh={name:m.name,primitives:[primitive]};meshes.push(mesh);
    if(m.weights.length){
      const ids=[...new Set(m.weights.flatMap(row=>row.map(([id])=>id)))];
      const joints=ids.map(id=>rig.joints.get(id));
      const inverse=joints.flatMap(r=>new T.Matrix4().makeTranslation(...r.bind.map(v=>-v)).toArray());
      node.skin=skins.push({joints:joints.map(j=>rows.indexOf(j)),inverseBindMatrices:add(inverse,'MAT4')})-1;
      const count=m.weights.reduce((n,v)=>Math.max(n,v.length),0);
      for(let j=0;j<count;j+=4){
        const idx=[],weights=[];
        for(const pairs of m.weights)for(let k=j;k<j+4;k++){
          idx.push(pairs[k]?ids.indexOf(pairs[k][0]):0);weights.push(pairs[k]?.[1]||0);
        }
        attrs['JOINTS_'+j/4]=add(idx,'VEC4',5123);
        attrs['WEIGHTS_'+j/4]=add(weights,'VEC4');
      }
    }else link(i,m.parent);
    if(m.weights.length)link(i,null);
    if(m.shapes.length){
      primitive.targets=m.shapes.map(s=>({POSITION:add(s.delta,'VEC3',5126,true)}));
      mesh.extras={targetNames:m.shapes.map(s=>s.name)};
      mesh.weights=m.shapes.map(()=>0);
      morphs.set(i,m.shapes);
    }
  }
  if(!skins.length)delete json.skins;
  return morphs;
}
