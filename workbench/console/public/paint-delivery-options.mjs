import {checkedLighting,lightingFields,retainedSky,sameLighting,worldDefaults,oceanDefault} from './lighting-state.mjs';
import {timingFields,brushChannel} from './animation-receipt.mjs';
import {renderLightingDefaults} from './render-lighting.mjs';
import {checkRenderOptics,renderOpticsDefaults} from './render-optics.mjs';
import {renderOptionsCatalog} from './render-limits.mjs';
import {bakeMotionBatch,openMotionSampler,openRenderPreferences,prepareArchivedPaint,processRenderOptions} from './uv-selection-geometry.mjs';

const delivery=request=>processRenderOptions({operation:'delivery',request,catalog:renderOptionsCatalog});
export const {sizes:deliverySizes,quality:deliveryQuality,bookmarkLimit:renderBookmarkLimit}=delivery({action:'catalog'});

// JSON normally omits undefined fields and turns non-finite numbers into null.
// Preserve explicit clears and keep invalid patch values distinct from null.
function wireFields(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return value??null;
  return Object.fromEntries(Object.entries(value).map(([key,entry])=>{
    if(entry===undefined)return [key,{}];
    return [key,typeof entry==='number'&&!Number.isFinite(entry)?{}:entry];
  }));
}

export const normalizeDeliveryOptions=raw=>delivery({action:'normalize',raw:raw??null});
export const deliveryEditorValues=raw=>delivery({action:'editor',raw:raw??null});
export const updateDeliveryOptions=(raw,patch)=>delivery({action:'update',raw:raw??null,patch:wireFields(patch)});
export const captureDeliverySettings=(raw,camera,savedCamera)=>
  delivery({action:'capture',raw:raw??null,camera:camera||null,savedCamera:savedCamera||null});
export const captureRenderPreset=raw=>delivery({action:'capturePreset',raw:raw??null});
export const checkRenderPreset=raw=>delivery({action:'checkPreset',raw:wireFields(raw)});
export const renderPresetPreferences=(raw,device='auto')=>delivery({action:'loadPreset',raw:wireFields(raw),device});

export function createRenderPreferences(initial){
  const {command,close}=openRenderPreferences({catalog:renderOptionsCatalog,local:initial??null});
  const project=doc=>doc?{id:doc.id,preset:doc.paint.renderPreset||null,hasCamera:Boolean(doc.paint.renderCamera)}:null;
  return {
    read:doc=>command({action:'read',project:project(doc),effective:false}),
    effective:doc=>command({action:'read',project:project(doc),effective:true}),
    local:()=>command({action:'local'}),
    setLocal:value=>command({action:'setLocal',value:value??null}),
    set:(doc,value)=>command({action:'set',project:project(doc),value:value??null}),
    reset:doc=>command({action:'reset',project:project(doc)}),
    close
  };
}

const bookmarks=request=>processRenderOptions({operation:'bookmarks',request});
function encodeBookmark(entry){
  if(!entry||typeof entry!=='object'||Array.isArray(entry)||!Object.hasOwn(entry,'name'))return entry;
  const {name}=entry;
  return {...entry,name:typeof name==='string'?Array.from({length:name.length},(_,i)=>name.charCodeAt(i)):null};
}
const encodeBookmarks=entries=>Array.isArray(entries)?entries.map(encodeBookmark):entries;
const decodeBookmarks=entries=>entries?.map(entry=>({...entry,name:String.fromCharCode(...entry.name)}));
export const checkedRenderCamera=value=>bookmarks({action:'camera',value});
export const checkedRenderBookmarks=entries=>decodeBookmarks(bookmarks({action:'check',entries:encodeBookmarks(entries)}));
export const editRenderBookmarks=(entries,command)=>decodeBookmarks(bookmarks({action:'edit',
  entries:encodeBookmarks(entries),command:{...command,patch:encodeBookmark(command.patch)}}));
export function sameDeliveryCamera(a,b){
  if(!a||!b)return a===b;
  return bookmarks({action:'sameCamera',a,b});
}

const differentLighting=(entry,paint)=>!!entry.lighting&&!sameLighting(entry.lighting,paint.renderLighting||renderLightingDefaults);
const differentOptics=(entry,paint)=>!!entry.optics&&JSON.stringify(entry.optics)!==JSON.stringify(paint.renderOptics??'source');

// A pinned 'source' means no explicit depth of field, even when the active
// camera has custom optics. A pin belongs to its bookmark until activation.
export function bookmarkOpticsCommands(paint,id,patch){
  const entry=paint.renderBookmarks?.find(item=>item.id===id);
  if(!entry?.optics)throw Error('机位或独立景深设置已变化，请重新编辑');
  const optics=checkRenderOptics({...(entry.optics==='source'?renderOpticsDefaults:entry.optics),...patch});
  const commands=[{op:'renderBookmark',action:'update',id,patch:{optics}}];
  if(activeRenderBookmark(paint)?.id===id)commands.push({op:'renderOptics',optics});
  return commands;
}

export function renderBookmarkCommands(entry,paint){
  const commands=[];
  if(!sameDeliveryCamera(entry.camera,paint.renderCamera))commands.push({op:'renderCamera',camera:entry.camera});
  if(differentLighting(entry,paint))
    commands.push({op:'renderLighting',lighting:entry.lighting});
  if(differentOptics(entry,paint))
    commands.push({op:'renderOptics',optics:entry.optics==='source'?null:entry.optics});
  return commands;
}

// Several bookmarks can share a pose. Prefer a matching pinned setup over an
// unpinned view, and keep list order for indistinguishable snapshots.
export function activeRenderBookmark(paint){
  if(!paint?.renderCamera)return;
  let active,score=-1;
  for(const entry of paint.renderBookmarks||[]){
    const pins=Number(!!entry.lighting)+Number(!!entry.optics);
    if(pins<=score||!sameDeliveryCamera(entry.camera,paint.renderCamera))continue;
    if(differentOptics(entry,paint)||differentLighting(entry,paint))continue;
    active=entry;score=pins;
    if(pins===2)break;
  }
  return active;
}

const projectRender=request=>processRenderOptions({operation:'project',request,catalog:renderOptionsCatalog});
// Vertex weights and audio envelopes never participate in time evaluation.
function motionData(clip){
  if(!clip.clips&&!clip.bones&&!clip.shapes&&!clip.audio&&!clip.sounds&&!clip.poses&&!clip.actions)return clip;
  return {...clip,clips:undefined,actions:undefined,audio:undefined,sounds:undefined,poses:undefined,bones:clip.bones?.map(b=>({...b,weights:undefined,bindings:undefined})),shapes:clip.shapes?.map(s=>({...s,deltas:undefined}))};
}
export const animationCurve=(clip,index,count,view)=>projectRender({action:'curve',clip:motionData(clip),index,count,view});
export const animationCurves=(clip,indices,count,view)=>projectRender({action:'curves',clip:motionData(clip),indices,count,view});
// The graph and property editor can read one authored track of a validated project, before layers,
// drivers or IK. Preserve its real binding and ancestors for Clip::read.
export function authoredTrackClip(source,track){
  const {start,end,fps,bones,shapes,armatures}=source;
  const clip={start,end,fps,tracks:[track]};
  if(track.kind==='shape')clip.shapes=shapes?.filter(b=>b.id===track.target);
  if(track.kind==='bone'||track.kind==='ik'){
    const chain=[];
    let id=track.target;
    // Validated bones are ordered with parents before their children.
    for(let i=(bones?.length??0)-1;i>=0&&id;i--)if(bones[i].id===id){
      chain.push(bones[i]);id=bones[i].parent;
    }
    clip.bones=chain.reverse();clip.armatures=armatures;
  }
  return clip;
}
export function graphTrackCurves(source,track,indices,count,view){
  const clip=authoredTrackClip(source,track);
  // A drag previews just one channel. For dense linear tracks, reuse the
  // playback row validator instead of encoding every key as JSON per move.
  const {keys}=track;
  if(indices.length===1&&keys.length>=512&&keys.length<=100001&&
    ['bone','shape','camera','object'].includes(track.kind)&&
    !track.path&&!track.route&&!track.limits&&!Object.keys(track.modifiers??{}).length&&
    // A timing edit can split one component off a whole key. Transport
    // its sorted channel indices separately from the dense numeric values.
    keys.every(k=>k.interpolation==='linear'&&Object.keys(k).length===(Array.isArray(k.channels)?4:3))){
    const sparse=keys.some(k=>k.channels);
    const {channels,...seed}=keys[0];
    const sampler=openMotionSampler(motionData({...clip,tracks:[{...track,keys:[seed]}]}));
    try{
      if(sampler?.slide(clip.tracks,[0])){
        const result=sampler.curve(indices[0],count,view,sparse?keys:null);
        if(result)return result;
      }
    }finally{sampler?.close();}
  }
  return animationCurves(clip,indices,count,view);
}

export const motionChannels=(clip,start,count)=>bakeMotionBatch(motionData(clip),start,count);
export function animationFrames(clip,frame,count,step=1){
  const data=motionData(clip);
  // Reuse the validated Rust sampler and numeric pose replies within this
  // batch. Invalid requests still go through the ordinary diagnostic path.
  if(Number.isInteger(count)&&count>1&&count<=128&&Number.isFinite(frame)&&Number.isFinite(step)){
    const sampler=openMotionSampler(data);
    if(sampler){
      try{
        const poses=[];
        for(let i=0;i<count;i++){
          const pose=sampler.sample(frame+step*i);
          if(!pose)break;
          poses.push(pose);
        }
        if(poses.length===count)return poses;
      }finally{sampler.close();}
    }
  }
  return projectRender({action:'frames',clip:data,frame,count,step});
}
export const sampleAnimation=(clip,frame)=>projectRender({action:'sample',clip:motionData(clip),frame});
const projectRenderFields=projectRender({action:'catalog'});
const projectRenderCommands=new Map(projectRenderFields.map(([op,field,payload])=>[op,{field,payload}]));
projectRenderCommands.set('animationPatch',{field:'animation',payload:'patch'});
projectRenderCommands.set('environmentPatch',{field:'renderLighting',payload:'patch'});
export const isProjectRenderCommand=op=>projectRenderCommands.has(op);
export const checkProjectRenderRegion=value=>processRenderOptions({
  operation:'projectRegion',value:encodeRenderField('renderRegion',value)??null
});

function encodeRenderField(field,value){
  if(field==='renderBookmarks')return encodeBookmarks(value);
  if(field==='renderPreset')return wireFields(value);
  if(field==='renderVisibility'&&value&&typeof value==='object'&&!Array.isArray(value))
    return Object.fromEntries(Object.entries(value).map(([name,flag])=>[name,typeof flag==='boolean'?flag:null]));
  if(field==='renderRegion'&&value&&typeof value==='object'&&!Array.isArray(value))
    return Object.fromEntries(Object.entries(value).map(([key,entry])=>
      [key,typeof entry===(key==='enabled'||key==='crop'?'boolean':'number')?entry:null]));
  if((field==='renderAppearance'||field==='renderOptics')&&value&&typeof value==='object'&&!Array.isArray(value))
    return Object.fromEntries(Object.entries(value).map(([key,entry])=>[key,entry===undefined?{}:entry]));
  return value;
}

function projectRenderState(paint,checkedField){
  return Object.fromEntries(projectRenderFields.flatMap(([,field])=>
    field===checkedField||paint[field]===undefined?[]:[[field,encodeRenderField(field,paint[field])]]));
}

export function validateProjectRender(paint,checkedPatch){
  // Only these two single-field edits return a fully checked replacement.
  // Keep dependent fields (e.g. preset and saved camera) together in Rust.
  const field=checkedPatch==='environmentPatch'?'renderLighting':checkedPatch==='animationPatch'?'animation':undefined;
  const state=projectRenderState(paint,field);
  if(Object.keys(state).length)projectRender({action:'normalize',state,validateOnly:true});
}

export function normalizeProjectRender(paint,restoring=false){
  const state=projectRenderState(paint);
  if(!Object.keys(state).length)return state;
  const result=projectRender({action:'normalize',state,restoring});
  if(result.renderBookmarks)result.renderBookmarks=decodeBookmarks(result.renderBookmarks);
  return result;
}

export const restoreArchivedPaint=(paint,checkedPanorama)=>prepareArchivedPaint(paint,renderOptionsCatalog,checkedPanorama);

// Full snapshots are for normalization and archive restore. Mirror the state
// dependencies in render_project::edit here, before encoding a large timeline
// or embedded HDR into the WASM request.
const editDependencies=new Map([
  ['renderCamera','renderPreset'],
  ['renderBookmarks','renderBookmarks'],['renderVisibility','renderVisibility']
]);
function editState(paint,op,field){
  if(op==='environmentPatch')return {renderLighting:paint.renderLighting??renderLightingDefaults};
  if(op==='animationPatch')return {animation:paint.animation??{start:1,end:120,fps:24,tracks:[]}};
  // A full replacement only compares deformation counts against the old
  // clip. Rust still validates all new tracks and computes both budgets.
  if(op==='animation'&&paint.animation){
    const {bones,shapes}=paint.animation;
    return {animation:{bones,shapes}};
  }
  const key=editDependencies.get(field);
  return !key||paint[key]===undefined?{}:{[key]:encodeRenderField(key,paint[key])};
}

// Only the store's previously validated, revision-matched scene snapshot
// qualifies. Never take a proof flag from a wire command or a saved project.
export function applyCheckedTrackPatch(paint,command){
  const {op,patch}=command,clip=paint.animation;
  if(op!=='animationPatch'||!clip||Object.keys(command).length!==2)return false;
  if(!Array.isArray(patch)){
    const channel=brushChannel(patch);
    if(channel){
      // Rust checks both deformation budgets using the entire rig. Stable
      // IDs and unchanged metadata preserve the validated track references.
      const [field,list]=channel;
      const {armatures,bones,shapes,start,end,fps}=clip;
      const rig={animation:{armatures,bones,shapes,start,end,fps,tracks:[]}};
      applyProjectRender(rig,command);
      const rows=clip[list].slice();
      for(const {index} of patch[field])rows[index]=rig.animation[list][index];
      paint.animation={...clip,[list]:rows};
      return true;
    }
    if(!patch?.timing)return false;
    // The envelope and the allowed fields are checked again by Rust. Apply
    // to a detached header so failure cannot change the cached project.
    const header={animation:{tracks:[]}};
    for(const key of timingFields)if(clip[key]!==undefined)header.animation[key]=clip[key];
    applyProjectRender(header,command);
    const next={...clip};
    for(const key of timingFields){
      if(header.animation[key]===undefined)delete next[key];
      else if(Object.hasOwn(patch.timing,key))next[key]=header.animation[key];
    }
    paint.animation=next;
    return true;
  }
  if(!patch.length||patch.length>128)return false;
  const positions=new Map(clip.tracks.map((t,i)=>[t.kind+'/'+t.target,i]));
  const indices=patch.map(row=>positions.get(row?.kind+'/'+row?.target));
  if(indices.includes(undefined)||new Set(indices).size!==indices.length)return false;
  const tracks=indices.map(i=>clip.tracks[i]);
  const retained=clip.tracks.reduce((n,t)=>n+t.keys.length,0)-tracks.reduce((n,t)=>n+t.keys.length,0);
  const updated=projectRender({action:'trackPatch',tracks,retained,patch});
  const next=clip.tracks.slice();
  indices.forEach((i,j)=>{next[i]=updated[j];});
  paint.animation={...clip,tracks:next};
  return true;
}

export function applyProjectRender(paint,command,visibility){
  const {field,payload}=projectRenderCommands.get(command.op);
  const wire=Object.fromEntries(Object.entries(command).map(([key,value])=>
    [key,key===payload?(field==='renderBookmarks'?encodeBookmark(value):encodeRenderField(field,value)):value===undefined?null:value]));
  if(command.op==='environmentPatch'){
    const world=wire.patch?.world,current=paint.renderLighting?.world;
    if(world&&typeof world==='object'&&!Array.isArray(world)){
      wire.patch={...wire.patch,world:current?{...world}:{...worldDefaults,...world}};
      if(!current?.ocean&&world.ocean&&typeof world.ocean==='object'&&!Array.isArray(world.ocean))
        wire.patch.world.ocean={...oceanDefault,...world.ocean};
    }
  }
  const state=editState(paint,command.op,field);
  // Only retain an existing sky for a pure settings patch. In particular,
  // removal, replacement and explicit null must use normal validation.
  let hdr;
  if(command.op==='environmentPatch'){
    const world=wire.patch?.world;
    if(world===undefined||world&&!Object.hasOwn(world,'hdr')){
      hdr=retainedSky(state.renderLighting);
      if(hdr)state.renderLighting=lightingFields(state.renderLighting,true);
    }
  }
  const changes=projectRender({
    action:'edit',state,command:wire,retainedPanorama:!!hdr,
    visibility:field==='renderVisibility'?visibility:undefined
  });
  if(changes.renderLighting)checkedLighting(changes.renderLighting,hdr);
  for(const [key,value] of Object.entries(changes)){
    if(value===null)delete paint[key];
    else paint[key]=key==='renderBookmarks'?decodeBookmarks(value):value;
  }
}

const slidingWindows=new WeakMap();

// For a validated, immutable clip, send only the interpolation endpoints and
// intervening keys for dense baked tracks. Rust still evaluates every pose.
// Cycles, sparse channels and time remapping need the original key domain.
export function motionWindow(clip){
  // Only main tracks are windowed. Strips retain their own action keys
  // for repeats and fades, and drivers read the resulting pose at this frame.
  if(clip.tracks.reduce((n,t)=>n+t.keys.length,0)<8192)
    return ()=>clip;
  const dense=new Set(clip.tracks.filter(t=>t.keys.length>=32&&
    ['bone','shape','camera','object'].includes(t.kind)&&!t.route&&!Object.keys(t.modifiers??{}).length&&
    t.keys.every(k=>!k.channels&&k.interpolation==='linear')));
  if(!dense.size)return ()=>clip;
  // Auto tangents need the key before and after the sampled segment.
  const custom=new Set([...dense].filter(t=>t.keys.some(k=>k.curves)));
  function upper(keys,frame){
    let lo=0,hi=keys.length;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(keys[mid].frame<=frame)lo=mid+1;else hi=mid;
    }
    return lo;
  }
  const windowAt=(first,count=1,step=1)=>{
    const last=first+(count-1)*step;
    const low=Math.min(first,last),high=Math.max(first,last);
    return {...clip,tracks:clip.tracks.map(t=>{
      if(!dense.has(t))return t;
      const keys=t.keys,pad=t.path||custom.has(t)?1:0;
      return {...t,keys:keys.slice(Math.max(0,upper(keys,low)-1-pad),upper(keys,high)+1+pad)};
    })};
  };
  // Only our own immutable windows can reuse the same prepared Rust rig.
  // Paths keep their padded keys and limits stay on the prepared track.
  // Custom curves and alternate window providers use the ordinary loader.
  if(!custom.size&&[...dense].every(t=>t.keys.every(k=>!k.ease))){
    const indices=[];
    clip.tracks.forEach((t,i)=>{if(dense.has(t))indices.push(i);});
    slidingWindows.set(windowAt,{clip,indices});
  }
  return windowAt;
}


// Keep one bounded window per live editor. The Rust sampler can slide within
// one immutable clip. A revision or editor teardown releases it.
export function liveMotion(clip,windowAt=motionWindow(clip)){
  let state,first,last,closed=false;
  const sliding=slidingWindows.get(windowAt);
  const span=Math.min(32,Math.ceil(4096/Math.max(1,clip.tracks.length,clip.bones?.length||0)));
  function prepare(frame,count,windowSize=count){
    if(closed)throw Error('动画采样已关闭');
    if(!state||frame<first||frame+(count-1)>last){
      const window=windowAt(frame,windowSize);
      if(!state||sliding?.clip!==clip||!state.slide(window.tracks,sliding.indices)){
        state?.close();state=null;
        state=openMotionSampler(motionData(window));
      }
      first=window===clip?-Infinity:frame;
      last=window===clip?Infinity:frame+windowSize-1;
    }
    return state;
  }
  return {
    sample(frame,draft,playing=false){
      return prepare(frame,1,playing?span:1)?.sample(frame,draft)??null;
    },
    bake(start,count){
      return prepare(start,count)?.bake(start,count)??motionChannels(windowAt(start,count),start,count);
    },
    close(){state?.close();state=null;closed=true;}
  };
}
