// Only saved keys, never sampled poses, skin weights or embedded HDR bytes.
export function sceneSummary({id:project,revision,paint},query){
  const {world,...settings}=paint.renderLighting??{};
  if(world){
    const {hdr,...params}=world;
    settings.world=params;
    if(hdr)settings.hdrWidth=Math.round(Math.sqrt(hdr.length*3/8));
    if(hdr&&query.get('panorama')==='digest')settings.hdrSha256=createHash('sha256').update(hdr).digest('hex');
  }
  if(query.get('section')==='environment')return {project,revision,lighting:settings};
  const {start,end,fps,tracks}=paint.animation??{start:1,end:120,fps:24,tracks:[]};
  const kind=query.get('kind'),target=query.get('target'),frame=query.get('frame');
  const counts=Object.create(null),rows=[];
  let keys=0;
  for(const track of tracks){
    counts[track.kind]=(counts[track.kind]??0)+1;
    keys+=track.keys.length;
    if(!kind||track.kind!==kind||target!==null&&track.target!==target)continue;
    const item={target:track.target,locked:!!track.locked,count:track.keys.length};
    if(frame!==null)item.key=track.keys.find(k=>k.frame===Number(frame))??null;
    rows.push(item);
  }
  return {project,revision,animation:{start,end,fps,counts,keys,...(kind?{kind,rows}:{})},lighting:settings};
}

// Only explicit CLI checks pay for hashing. Keep large tracks, weights and HDR
// data in the workbench. Selected keys are checked separately by the Rust CLI.
import {createHash} from 'node:crypto';
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const escapePath=s=>s.replaceAll('~','~0').replaceAll('/','~1');
export function sceneState(doc,{select=[]}={}){
  if(!Array.isArray(select))throw Error('请指定关键帧列表');
  const requests=new Map(),keys=Array(select.length).fill(null);
  for(const [i,{kind,target,frame}] of select.entries()){
    if(typeof kind!=='string'||typeof target!=='string'||!Number.isSafeInteger(frame))throw Error('关键帧定位无效');
    const id=JSON.stringify([kind,target]);
    if(!requests.has(id))requests.set(id,new Map());
    const frames=requests.get(id);
    if(frames.has(frame))throw Error('关键帧重复');
    frames.set(frame,i);
  }
  const sections=Object.create(null);
  function fields(prefix,obj,skip){
    for(const [name,value] of Object.entries(obj)){
      if(!skip.includes(name)&&value!==undefined)sections[prefix+'/'+escapePath(name)]=digest(value);
    }
  }
  fields('',doc,['id','revision','updated','paint']);
  fields('/paint',doc.paint,['animation']);
  if(doc.paint.animation){
    const {tracks}=doc.paint.animation;
    fields('/paint/animation',doc.paint.animation,['tracks']);
    sections['/paint/animation/tracks']=digest(tracks.map(t=>[t.kind,t.target]));
    for(const track of tracks){
      const {kind,target}=track,frames=requests.get(JSON.stringify([kind,target]));
      const path='/paint/animation/tracks/'+escapePath(kind)+'/'+escapePath(target);
      if(Object.hasOwn(sections,path))throw Error('轨道不唯一');
      if(!frames){sections[path]=digest(track);continue;}
      const masked=track.keys.map(key=>{
        const index=frames.get(key.frame);
        if(index===undefined)return key;
        if(keys[index])throw Error('关键帧不唯一');
        keys[index]={key,locked:!!track.locked};
        return key.frame;
      });
      sections[path]=digest({...track,keys:masked});
    }
  }
  return {project:doc.id,revision:doc.revision,sections,keys};
}
