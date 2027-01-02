import {createHash} from 'node:crypto';
import {applyProjectRender} from './public/paint-delivery-options.mjs';

// Only touch the selected object's rig and keyed channels. Scene timing,
// cameras, audio and unrelated animation remain owned by the destination.
const keys=['armatures','bones','shapes','tracks'];
const identity=(key,v)=>key==='tracks'?v.kind+'/'+v.target:v.id;
const signature=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
export function linkMotion(paint,source,record,names){
  if(record.keepMotion)return;
  const prefix='L'+record.id.slice(0,8)+'_',selected=new Set(names);
  const clip=structuredClone(paint.animation??{start:source?.start,end:source?.end,fps:source?.fps,tracks:[]});
  const slice=c=>keys.map(k=>(c[k]??[]).filter(v=>owned[k].has(identity(k,v))));
  const owned=Object.fromEntries(keys.map(k=>[k,new Set(record.motion?.[k])]));
  if(record.motion&&signature(slice(clip))!==record.motion.digest)
    throw Error('本地动画已修改，请在局部覆盖里保留本地动画');
  const incoming={armatures:[],bones:[],shapes:[],tracks:[]};
  const rigs=new Set(),bones=new Set(),shapes=new Set();
  for(const b of source?.bones??[]){
    if(!selected.has(b.object))continue;
    if(b.parent&&!bones.has(b.parent))throw Error('引用的骨骼依赖其他集合，请引用整个模型');
    bones.add(b.id);
    const fresh={...b,id:prefix+b.id,object:prefix+b.object};
    if(b.parent)fresh.parent=prefix+b.parent;
    if(b.armature){rigs.add(b.armature);fresh.armature=prefix+b.armature;}
    if(b.bindings)fresh.bindings=Object.fromEntries(Object.entries(b.bindings)
      .filter(([name])=>selected.has(name)).map(([name,s])=>[prefix+name,s]));
    incoming.bones.push(fresh);
  }
  for(const a of source?.armatures??[])if(rigs.has(a.id))incoming.armatures.push({...a,id:prefix+a.id});
  for(const s of source?.shapes??[])if(selected.has(s.object)){
    shapes.add(s.id);incoming.shapes.push({...s,id:prefix+s.id,object:prefix+s.object});
  }
  for(const t of source?.tracks??[]){
    const targets={bone:bones,ik:bones,shape:shapes,object:selected}[t.kind];
    if(!targets?.has(t.target))continue;
    if(t.parent&&!targets.has(t.parent))throw Error('动画依赖其他集合，请引用整个模型');
    incoming.tracks.push({...t,target:prefix+t.target,...t.parent&&{parent:prefix+t.parent}});
  }
  if(!record.motion&&!keys.some(k=>incoming[k].length))return;
  if(source&&clip.fps!==source.fps&&incoming.tracks.length)throw Error('请先统一引用工程和本地工程的动画帧率');
  if(source&&incoming.tracks.length){
    clip.start=Math.min(clip.start,source.start);clip.end=Math.max(clip.end,source.end);
  }
  for(const k of keys){
    const local=(clip[k]??[]).filter(v=>!owned[k].has(identity(k,v)));
    owned[k]=new Set(incoming[k].map(v=>identity(k,v)));
    if(local.some(v=>owned[k].has(identity(k,v))))throw Error('动画通道与本地修改冲突，请保留本地动画');
    clip[k]=[...local,...incoming[k]];
  }
  applyProjectRender(paint,{op:'animation',clip});
  record.motion=Object.fromEntries(keys.map(k=>[k,[...owned[k]]]));
  record.motion.digest=signature(slice(paint.animation));
}
