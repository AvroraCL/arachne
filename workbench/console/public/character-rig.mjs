import {capacity} from './uv-selection-geometry.mjs';
import * as T from 'three';
import {segmentWeights} from './uv-selection-geometry.mjs';
import {reflected,reflectedName} from './animation-edit.mjs';

export function automaticWeights(meshes,bones,object,blend=.10){
  const unlocked=bones.filter(b=>b.object===object&&!b.weightLocked);
  if(!unlocked.length)throw Error('请先解锁需要分配的骨骼');
  const locked=bones.filter(b=>b.object===object&&b.weightLocked);
  const points=new Float64Array(meshes.reduce((n,m)=>n+m.geometry.attributes.position.count*3,0));
  const p=new T.Vector3(),box=new T.Box3();
  let cursor=0;
  for(const m of meshes){
    const a=m.geometry.attributes.position;
    for(let i=0;i<a.count;i++){
      p.fromBufferAttribute(a,i).applyMatrix4(m.matrixWorld);box.expandByPoint(p);
      points[cursor++]=p.x;points[cursor++]=-p.z;points[cursor++]=p.y;
    }
  }
  const radius=box.getSize(p).length()*blend;
  if(!points.length||!(radius>0))throw Error('网格尺寸无效');
  const segments=unlocked.flatMap(b=>[...b.head,...b.tail]);
  const next=unlocked.map(b=>({...b,weight:0,weights:{}}));
  let entries=0;
  // Bound the dense temporary matrix to about 8 MiB even with large rigs.
  const batchSize=3*Math.max(1,Math.min(4096,Math.floor(1048576/unlocked.length)));
  for(let j=0;j<points.length;j+=batchSize){
    const batch=points.subarray(j,j+batchSize),out=segmentWeights(batch,segments,radius);
    for(let k=0;k<batch.length/3;k++){
      const i=j/3+k,free=1-locked.reduce((sum,b)=>sum+(b.weights?.[i]??b.weight),0);
      if(free< -1e-7)throw Error('锁定的权重总和超过 1');
      for(let b=0;b<next.length;b++){
        const w=out[k*next.length+b]*free;
        if(w>0){
          if(++entries>capacity.weights)throw Error('权重过多，请减少骨骼或简化网格');
          next[b].weights[i]=w;
        }
      }
    }
  }
  const map=new Map(next.map(b=>[b.id,b]));
  return bones.map(b=>map.get(b.id)??b);
}

export function addJoint(clip,active,operation,frame,axis=0){
  const bones=clip.bones.slice(),id=crypto.randomUUID();
  const unique=base=>{
    let name=base,n=1;while(bones.some(b=>b.name===name))name=base+'.'+String(n++).padStart(3,'0');
    return name;
  };
  const bone={id,object:active.object,armature:active.armature,collection:active.collection,local:active.local,roll:active.roll,chain:0,weight:0,weights:{}};
  if(operation==='extrude'){
    bone.name=unique(active.name);
    bone.parent=active.id;bone.head=active.tail.slice();
    bone.tail=bone.head.map((v,i)=>v+active.tail[i]-active.head[i]);
  }else{
    const mirror=p=>p.map((v,i)=>i===axis?-v:v);
    if(!active.head[axis]&&!active.tail[axis])throw Error('骨骼位于镜像面上，请先拖到一侧');
    if(reflected(active,bones))throw Error('已存在配对骨骼');
    const pair=reflectedName(active.name);
    if(pair===active.name){
      const side=(active.tail[axis]||active.head[axis])>0?'L':'R';
      const base=active.name;
      const a=base+'.'+side,b=base+'.'+(side==='L'?'R':'L');
      if(bones.some(o=>[a,b].includes(o.name)))throw Error('左右名称冲突，请先重命名');
      bones[bones.indexOf(active)]={...active,name:a};bone.name=b;
    }else bone.name=pair;
    const parent=bones.find(b=>b.id===active.parent);
    bone.parent=(parent&&reflected(parent,bones)?.id)||active.parent||'';
    bone.head=mirror(active.head);bone.tail=mirror(active.tail);
  }
  const track={kind:'bone',target:id,keys:[{frame,values:[0,0,0,0,0,0],interpolation:'smooth'}]};
  return {...clip,bones:[...bones,bone],tracks:[...clip.tracks,track]};
}

export function moveJoint(bones,id,end,point){
  const current=bones.find(b=>b.id===id);
  if(!current)return bones;
  const same=(p,q)=>p.every((v,i)=>Math.abs(v-q[i])<1e-7);
  const parent=end==='head'?bones.find(b=>b.id===current.parent&&same(b.tail,current.head)):current;
  return bones.map(b=>{
    if(parent&&b.id===parent.id)return {...b,tail:point};
    if(parent&&b.parent===parent.id&&same(b.head,parent.tail)||b.id===id)return {...b,head:point};
    return b;
  });
}

export function reparent(bones,id,parent){
  const target=bones.find(b=>b.id===id),owner=bones.find(b=>b.id===parent);
  if(!target||parent&&(!owner||(target.armature||'')!==(owner.armature||'')))throw Error('父骨骼必须属于同一骨架');
  const todo=bones.map(b=>b===target?{...b,parent}:b),out=[],done=new Set();
  while(todo.length){
    const k=todo.findIndex(b=>!b.parent||done.has(b.parent));
    if(k<0)throw Error('不能将骨骼设为自身或其子级的子级');
    const [b]=todo.splice(k,1);done.add(b.id);out.push(b);
  }
  return out;
}
