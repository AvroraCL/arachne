import {gpuExposure} from './animation-gpu-exposure.mjs';
import {useTraceHistory} from './trace-temporal.mjs';
import {timingDelta} from './animation-receipt.mjs';
import {studio} from './studio-runtime.mjs';
import {sequenceResolution,animationPaintRequest,readAnimationPaint} from './sequence-paint.mjs';
import {capacity,createExposure} from './uv-selection-geometry.mjs';
import {poseKeys,applyPose,framePlan,editFrame} from './animation-edit.mjs';
import {animationCommand,editTrack,previewTrack,blankClip,channelKey,editSelectedKeys,splitKeys,keyId,hasChannel} from './animation-keys.mjs';
import {animationFrames,sampleAnimation,motionWindow,liveMotion} from './paint-delivery-options.mjs';
import {soundtrack,audioTracks} from './animation-audio.mjs';
import {packCamera} from './animation-view.mjs';
import {compositionKey} from './text-input.mjs';

export const labels={camera:'摄像机',object:'物体',light:'灯光',material:'材质',opacity:'图层不透明度',bone:'骨骼 · FK',ik:'末端目标 · IK',shape:'形态键'};
export const interpolation={smooth:'缓入缓出',linear:'线性',step:'恒定',in:'缓入',out:'缓出',bezier:'贝塞尔'};
export {blankClip};
const unit=[0,0,0,0,0,0,1,1,1];
const fallback={eye:[2,1.2,2],target:[0,0,0],up:[0,1,0],fov:38,orthoHeight:2};
export const same=(a,b)=>a.kind===b.kind&&a.target===b.target;
export function keyed(clip,target,key,parent){
  let [next,t]=editTrack(clip,target);
  if(!t){t={...target,keys:[]};next.tracks.push(t);}
  if(parent)t.parent=parent;else delete t.parent;
  t.keys=t.keys.filter(k=>k.frame!==key.frame).concat(key).sort((a,b)=>a.frame-b.frame);
  return next;
}

// Baked camera tracks can contain hard cuts without timeline markers.
// Reject large changes in framing before any local block matching.
export function resetExposure(cuts,previous,n,step,a,b){
  if(previous===undefined||n!==previous+step||cuts.some(m=>m.frame>previous&&m.frame<=n))return true;
  if(!a||!b)return a!==b;
  if(a[11]!==b[11])return true;
  const range=c=>Math.hypot(c[3]-c[0],c[4]-c[1],c[5]-c[2]);
  const span=c=>c[11]?c[10]:2*range(c)*Math.tan(c[9]*Math.PI/360);
  const near=Math.min(span(a),span(b)),far=Math.max(span(a),span(b));
  if(far>near*1.25||Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2])>near*.3)return true;
  const dot=(a[3]-a[0])*(b[3]-b[0])+(a[4]-a[1])*(b[4]-b[1])+(a[5]-a[2])*(b[5]-b[2]);
  return dot<.98*range(a)*range(b)||a[6]*b[6]+a[7]*b[7]+a[8]*b[8]<.98;
}

export function resolveMotion(clip,paint){
  return {...clip,markers:(clip.markers||[]).map(m=>{
    const camera=paint?.renderBookmarks?.find(b=>b.id===m.bookmark)?.camera;
    return camera?{...m,camera:packCamera(camera)}:m;
  })};
}
export function createSession(project,getView,error,previewPending){
  let bindingEdit=false;
  let frame=1,playOrigin=1,clip=blankClip(),current={kind:'camera',target:'view'},draft=null;
  let mode='orbit',parent='',pose=[],id,revision,playing=false,loop=studio.loop,raf=0,deadline=0,disposed=false;
  let exportSide=512;
  let generation=0,playback=0,controller,exporting=false,cancelled=false,writing,previousView,focus='',missing='';
  let auto=studio.autoKey,tool='',trail=false,batch,paintKey='',resolved,windowAt,live,rest,readyTargets;
  let selection=new Set(),clipboard=[],preCut,posePreview=null;
  let joints=new Set(),snap=studio.frameSnap;
  let inactiveCache,soundIndex=0;
  const audio=soundtrack(()=>id);
  const listeners=new Set(),cancelHandlers=new Set(),sheetHandlers=new Map(),doc=()=>project.document;
  const track=()=>clip.tracks.find(t=>same(t,current));
  const key=()=>track()?.keys.find(k=>k.frame===frame);
  const tell=(reason='all')=>{if(!disposed)for(const fn of listeners)fn(reason);};
  const lights=()=>doc()?.paint.renderLighting?.lights||[];
  function entries(kind){
    const d=doc(),p=d?.paint;
    switch(kind){
      case 'bone':case 'ik':return (clip.bones||[]).map(b=>[b.id,b.name]);
      case 'shape':return (clip.shapes||[]).map(b=>[b.id,b.name]);
      case 'camera':return [['view','活动视图']];
      case 'object':return [['*','整个模型'],...(project.scene?.sceneItems||[]).map(o=>[o.label,p?.objectNames?.[o.label]||o.label])];
      case 'light':return lights().map(o=>[o.id,o.name]);
      case 'material':return [...new Set([d?.source.material,...(project.scene?.materialUsers?.keys()||[])])].filter(Boolean).map(n=>[n,n]);
      case 'opacity':return (p?.layers||[]).filter(o=>!o.locked).map(o=>[o.id,o.name]);
    }
  }
  function title(t){return entries(t.kind).find(([v])=>v===t.target)?.[1]||'未找到 · '+t.target;}
  const camera=()=>getView()?.readCamera()||doc()?.paint.renderCamera||fallback;
  const enabledTrack=t=>!t?.muted&&(t?.solo||!clip.tracks.some(o=>o.solo));
  const isolated=tracks=>sampleAnimation({...clip,markers:[],strips:[],drivers:[],tracks},frame);
  function values(){
    if(draft)return draft;
    const found=pose.find(p=>same(p,current));
    if(found&&current.kind!=='bone')return found.values;
    // The solver emits a neutral FK row even when this track is muted.
    const t=track();
    if(found&&(!t||enabledTrack(t)))return found.values;
    if(t){
      if(inactiveCache?.t!==t||inactiveCache.frame!==frame)
        inactiveCache={t,frame,values:isolated([{...t,muted:false}]).find(p=>same(p,current))?.values??initial()};
      return inactiveCache.values;
    }
    return initial();
  }
  const rowId=t=>t.kind+'/'+t.target;
  function baseRows(tracks){
    // A key is written before strips, drivers and noise. Recover untouched
    // channels from that stage, or inserting a key applies these effects twice.
    const layered=new Set();
    for(const s of clip.strips||[])if(!s.muted)layered.add(rowId(s.action));
    for(const d of clip.drivers||[])if(!d.muted)layered.add(rowId(d));
    const solo=clip.tracks.some(o=>o.solo);
    const source=tracks.filter(t=>t.muted||solo&&!t.solo||layered.has(rowId(t))||Object.values(t.modifiers||{}).some(m=>m.noise));
    if(!source.length)return [];
    const ids=new Set(source.map(rowId));
    const rows=isolated(source.map(t=>{
      const modifiers=Object.fromEntries(Object.entries(t.modifiers||{}).map(([i,m])=>[i,{...m,noise:0}]));
      return {...t,muted:false,solo:false,modifiers};
    }));
    return rows.filter(t=>ids.has(rowId(t))).map(t=>{
      if(!draft||!same(t,current))return t;
      return {...t,values:rest?draft.map((v,i)=>v===rest[i]?t.values[i]:v):draft};
    });
  }
  function keyPose(){
    const rows=baseRows(clip.tracks.filter(t=>t.kind==='bone'||t.kind==='ik'));
    if(!rows.length)return api.pose;
    const ids=new Set(rows.map(rowId));
    return [...rows,...api.pose.filter(t=>!ids.has(rowId(t)))];
  }
  function initial({kind,target}=current){
    if(kind==='bone')return [0,0,0,0,0,0];
    if(kind==='shape')return [0];
    if(kind==='ik')return clip.bones?.find(b=>b.id===target)?.tail||[0,0,0];
    if(kind==='camera')return packCamera(camera());
    if(kind==='light'){
      const l=lights().find(o=>o.id===target);return l?[...l.position,l.intensity]:[0,1,0,1];
    }
    if(kind==='opacity')return [doc()?.paint.layers.find(l=>l.id===target)?.opacity??1];
    if(kind==='material')return [1,1];
    return unit;
  }
  function stop(){
    playback++;cancelAnimationFrame(raf);clearTimeout(deadline);audio.stop();
    if(playing){playing=false;tell('play');preview();}
  }
  function sample(step=1,end=clip.end){
    draft=null;rest=null;posePreview=null;
    if(!resolved){resolved=resolveMotion(clip,doc()?.paint);windowAt=motionWindow(resolved);live=liveMotion(resolved,windowAt);}
    if(!clip.tracks.length&&!clip.markers?.length&&!clip.bones?.length)pose=[];
    else if(!exporting)pose=live.sample(frame,null,playing)??sampleAnimation(windowAt(frame),frame);
    else if(batch&&frame>=batch.start&&(frame-batch.start)%batch.step===0&&(frame-batch.start)/batch.step<batch.data.length)
      pose=batch.data[(frame-batch.start)/batch.step];
    else{
      const count=Math.min(32,1+Math.floor((end-frame)/step),Math.ceil(4096/Math.max(1,clip.tracks.length,clip.bones?.length||0)));
      batch={start:frame,step,data:animationFrames(windowAt(frame,count,step),frame,count,step)};
      pose=batch.data[0];
    }
    if(!clip.tracks.some(t=>t.kind==='camera'||t.solo)&&resolved.markers.some(m=>m.camera)){
      preCut??=packCamera(doc()?.paint.renderCamera||camera());
      if(!pose.some(t=>t.kind==='camera'))pose=[...pose,{kind:'camera',target:'view',values:preCut}];
    }
    parent=track()?.parent||'';
    const near=track()?.keys.findLast(k=>k.frame<=frame)??track()?.keys[0];
    mode=near?.interpolation??(studio.interpolation!=='auto'?studio.interpolation:current.kind==='camera'?'orbit':'smooth');
  }
  async function display(inTick=false){
    const view=getView(),d=doc();
    if(!view||disposed||!d)return;
    if(view!==previousView){paintKey='';previousView?.animationTools?.(null);}
    previousView=view;
    const active=track(),enabled=enabledTrack(active);
    let next=draft&&enabled?[...pose.filter(p=>!same(p,current)),{...current,values:draft,parent:parent||null,aim:active?.aim}]:pose;
    if(draft&&enabled&&['bone','ik'].includes(current.kind)){
      const keys=[{frame,values:draft,interpolation:'linear'}];
      const t={...current,keys,solo:active?.solo,limits:active?.limits};
      next=live.sample(frame,t)??previewTrack(windowAt,frame,t);
    }
    if(posePreview)next=posePreview.pose;
    const token=++generation;
    controller?.abort();
    const operations=[];
    const absent=[];
    readyTargets??=new Map();
    const available=(kind,id)=>{
      if(!readyTargets.has(kind))readyTargets.set(kind,new Set(entries(kind).map(([id])=>id)));
      return readyTargets.get(kind).has(id);
    };
    for(const t of next){
      // Binding objects are already validated in the pass over the entire rig below.
      if(!available(t.kind,t.target)){absent.push(t.target);continue;}
      for(const id of [t.parent,t.aim])if(id&&!available('object',id))absent.push(id);
      if(t.kind==='opacity')operations.push({id:t.target,opacity:t.values[0]});
    }
    for(const item of [...clip.bones||[],...clip.shapes||[]])if(!available('object',item.object))absent.push(item.object);
    for(const b of clip.bones||[])for(const target of Object.keys(b.bindings||{})){
      if(!available('object',target)&&!absent.includes(target))absent.push(target);
    }
    missing=absent.length?'未找到动画目标 · '+absent.join('、'):'';
    if(exporting&&missing)throw Error(missing);
    const editRest=bindingEdit&&!playing&&!exporting&&current.kind==='bone'&&!posePreview;
    if(editRest)next=next.filter(t=>t.kind==='camera'||t.kind==='light');
    view.animationFrame(next,playing,clip,frame);
    view.animationTools?.(exporting||playing||!current.target?null:{
      frame,editRest,saveBones:bones=>write({...clip,bones}),current,pose:next,tool:posePreview||track()?.locked||track()?.route&&tool==='translate'?'':tool,trail,clip:resolved,values:values(),
      joints,pickBone:(id,extend)=>{
        if(extend&&joints.has(id)&&joints.size>1){
          joints.delete(id);select('bone',joints.has(current.target)?current.target:[...joints].at(-1),true);
        }else select('bone',id,extend);
      },
      update:(v,indices,done)=>api.edit(v,indices,done)
    });
    if(!operations.length){
      paintKey='';view.setAnimationPaint(null);
      // Present the pose inside this animation callback. Asynchronous paint
      // still schedules its own redraw when the requested pixels arrive.
      if(inTick&&playing)view.flushPlayback?.();
      return;
    }
    const size=exporting?exportSide:256;

    const body=animationPaintRequest(d,size,operations);
    try{
      if(paintKey===body)return;
      controller=new AbortController();
      const bytes=await readAnimationPaint(d.id,body,size,controller.signal);
      if(token!==generation||disposed)return;
      view.setAnimationPaint(bytes,size);paintKey=body;
    }catch(e){if(e.name!=='AbortError')throw e;}
  }
  const preview=()=>display().catch(e=>{stop();error(e);});
  function seek(n,reason='frame',preserveDraft=false){
    const pending=preserveDraft?{draft,rest,parent,mode}:null;
    frame=editFrame(n);
    sample();
    if(pending&&!track()?.locked)({draft,rest,parent,mode}=pending);
    preview();tell(reason);
  }
  function select(kind,target,extend=false){
    if(exporting)return;
    stop();
    if(kind!==current.kind)tool='';
    const next={kind,target:target??entries(kind)[0]?.[0]??''};
    const retain=!!draft&&same(current,next);
    if(!retain)current=next;
    if(!extend)joints.clear();
    if(kind==='bone'||kind==='ik')joints.add(current.target);
    seek(frame,'all',retain);
  }
  function sync(){
    const d=doc();if(!d||disposed)return;
    if(id!==d.id||revision!==d.revision){
      if(exporting)cancelled=true;
      stop();
      live?.close();clip=d.paint.animation??blankClip();batch=resolved=readyTargets=null;
      if(!writing||id!==d.id)selection=new Set();
      if(id!==d.id){
        writing=null;
        soundIndex=0;
        frame=clip.start;current=clip.tracks.length?{kind:clip.tracks[0].kind,target:clip.tracks[0].target}:{kind:'camera',target:'view'};
        focus='';preCut=null;clipboard=[];tool='';joints.clear();
        if(['bone','ik'].includes(current.kind))joints.add(current.target);
      }
      id=d.id;revision=d.revision;
      // A partial insert only owns the channels it wrote. Keep the pose
      // through the project notification until the write acknowledges them.
      seek(frame,'all',!!writing&&!!draft&&(draft!==writing.draft||
        (writing.channels&&writing.rest||writing.keepPose)&&writing.frame===frame&&writing.current===current));
    }else if(previousView!==getView()&&!exporting){preview();tell();}
  }
  function busyWrite(){
    if(!writing)return false;
    error(Error('正在保存动画，请稍后重试'));return true;
  }
  async function write(next,at=frame,selectionAfter,{insert=false,channels}={}){
    if(exporting)return;
    const prior=writing;
    if(prior&&!(insert&&prior.insert&&prior.id===id)){busyWrite();return false;}
    stop();
    if(next.preview&&(next.preview[0]<next.start||next.preview[1]>next.end))next={...next,preview:undefined};
    const keepPose=!!draft&&at===frame&&!!timingDelta(clip,next);
    const request={id,frame,current,selection,draft,insert,next,keepPose,channels,rest};
    try{
      const previous=prior?prior.next:doc()?.paint.animation;
      request.job=project.commands([animationCommand(previous,next)],project.origin(),{after:prior?.job});
      writing=request;
      tell('saving');
      const result=await request.job;
      // Several component insertions may have been queued on the same frame.
      // Rest is local to one edit; a seek, a new target or a new project
      // replaces it. Do not clear the pose on a failed or stale write.
      const submitted=request.draft;
      const ownPose=!disposed&&result?.id===id&&request.id===id&&request.frame===frame&&
        request.current===current&&submitted&&draft&&rest&&request.rest===rest&&insert;
      if(ownPose){
        for(const i of channels??submitted.keys())rest[i]=submitted[i];
      }
      if(!disposed&&result?.id===id&&request.id===id&&result.revision===doc()?.revision){
        if(writing===request&&selectionAfter&&selection===request.selection)selection=selectionAfter;
        sync();
        if(ownPose&&writing===request&&draft&&rest&&draft.every((v,i)=>v===rest[i]))
          seek(frame,'all');
        if(writing===request&&frame===request.frame&&current===request.current&&!draft&&
           (at!==frame||selectionAfter))seek(at,'all');
        return true;
      }
    }catch(e){
      if(!disposed&&id===request.id&&(!writing||writing===request)){
        error(e);
        if(!draft)seek(frame,'all');
      }
    }finally{
      if(writing===request){writing=null;tell('saved');}
    }
  }
  function protect(t=track()){
    if(!t?.locked)return false;
    error(Error('轨道已锁定'));return true;
  }
  function save(channels){
    if(current.kind==='bone'&&joints.size>1&&!Array.isArray(channels)){
      try{return write(poseKeys(clip,frame,keyPose(),joints,'key'));}catch(e){return error(e);}
    }
    if(protect())return;
    if(!current.target)return error(Error('请先选择动画目标'));
    const source=track();
    const v=current.kind==='camera'&&!draft?packCamera(camera()):(source&&baseRows([source])[0]?.values)??values();
    const ease=key()?.ease;
    const k={frame,values:v,interpolation:mode,...(ease?{ease}:{}),...(key()?.curves?{curves:key().curves}:{})};
    // Rapid insertions build from the last submitted key, even if the user
    // has moved the playhead before the server returns its revision.
    const sourceClip=writing?.insert&&writing.id===id?writing.next:clip;
    if(Array.isArray(channels)){
      const next=channelKey(sourceClip,current,k,channels,rest||track()?.rest||initial());
      const t=next.tracks.find(t=>same(t,current));
      if(parent)t.parent=parent;
      return write(next,frame,undefined,{insert:true,channels});
    }else return write(keyed(sourceClip,current,k,parent),frame,undefined,{insert:true});
  }
  function changeKey(patch){
    if(!key()||protect())return;
    const n=patch.frame??frame;
    if(n!==frame&&track().keys.some(k=>k.frame===n))return error(Error('该帧已有关键帧'));
    const [next,t]=editTrack(clip,current);
    t.keys=t.keys.filter(k=>k.frame!==frame);
    if(patch.remove!==true)t.keys.push({...key(),...patch});
    t.keys.sort((a,b)=>a.frame-b.frame);
    next.tracks=next.tracks.filter(t=>t.keys.length);
    write(next,n,patch.remove?new Set():undefined);
  }
  function play(){playRange(clip.preview||[clip.start,clip.end]);}
  function playRange([from,to]){
    if(exporting)return;
    if(playing)return stop();
    if(posePreview)seek(frame);
    playOrigin=frame;
    if(frame>=to||frame<from)seek(from);
    const run=++playback,base=frame,began=performance.now(),length=to-from+1;
    const sound=(start,at)=>audio.start(audioTracks(clip),start,clip.fps,at,to).catch(error);
    let cycle=0;
    sound(base,began);
    playing=true;tell('play');
    const tick=async stamp=>{
      if(!playing||disposed||run!==playback)return;
      // Keep the browser's stable presentation timestamp for ordinary clips.
      // High-rate clips may also wake between refreshes, using the same clock.
      const now=clip.fps<=60?Math.max(began,stamp):performance.now();
      const step=Math.floor((now-began)*clip.fps/1000);
      let n=base+step;
      if(n>to&&!loop){seek(to);stop();return;}
      const round=Math.floor((n-from)/length);
      n=from+(n-from)%length;
      if(cycle!==round){cycle=round;sound(from,began+(round*length+from-base)*1000/clip.fps);}
      if(n!==frame){
        frame=n;
        try{
          sample();
          const pending=display(true);
          tell('frame');
          await pending;
        }catch(e){stop();error(e);return;}
      }else if(clip.fps>60&&!document.hidden&&length>1){
        // An early refresh can leave the compositor idle for an entire refresh
        // period. Wake only at the next actual pose, never spin on the same one.
        deadline=setTimeout(()=>{
          if(!playing||disposed||run!==playback)return;
          if(document.hidden)raf=requestAnimationFrame(tick);
          else tick();
        },Math.ceil(began+(step+1)*1000/clip.fps-now));
        return;
      }
      if(playing&&run===playback)raf=requestAnimationFrame(tick);
    };
    raf=requestAnimationFrame(tick);
  }
  async function output(type,width,height,progress,options={},directory){
    if(disposed)throw Error('动画会话已关闭');
    if(exporting)throw Error('正在导出动画，请等待当前任务结束');
    if(writing)throw Error('请等待动画修改保存后再导出');
    if(api.pending)throw Error('请先插帧或还原当前修改，再导出动画');
    stop();
    const view=getView();
    if(!view)throw Error('请等待三维视口载入');
    const before=frame,snapshot=clip,projectId=doc().id;
    const {start,end,step,count}=framePlan(snapshot,options);
    exportSide=sequenceResolution(doc(),width,height,true,view);
    const liveCamera=clip.tracks.some(t=>t.kind==='camera'&&!t.muted&&(!clip.tracks.some(o=>o.solo)||t.solo));
    const settings=[projectId,doc().revision,doc().textureSetName,width,height,options,clip,
      liveCamera?null:preCut||view.readCamera(),view.animationSettings?.(),doc().paint.renderOptics];
    const stamp=options.resume?JSON.stringify(settings):undefined;
    exporting=true;cancelled=false;
    try{
      const {exportFrames}=await import('./animation-export.mjs');
      const stopped=()=>cancelled||disposed||view!==getView();
      // Do not record a proxy texture into early frames or a resume receipt.
      const started=performance.now();
      while(previewPending?.()||view.slotPreviewPending?.()){
        if(stopped())throw Error('已停止导出');
        if(performance.now()-started>120000)throw Error('材质仍在加载，请等待视口更新完成后重试');
        progress(0,count,'正在载入材质');
        await new Promise(resolve=>setTimeout(resolve,40));
      }
      if(stopped())throw Error('已停止导出');
      if(snapshot.simulation)await view.prepareSimulation(snapshot);
      if(stopped())throw Error('已停止导出');
      const capture=view.beginAnimationExport(width,height,options,stopped);
      const {blur=1,shutter=.5,temporal=0}=options;
      const animatedTime=snapshot.simulation||doc().paint.renderLighting?.world?.ocean;
      let last='',previous,previousCamera,exposure,gpu;
      const cpu=()=>createExposure(width,height,blur>1,!!temporal);
      try{
        if(!options.matte&&(blur>1||(temporal&&!useTraceHistory(options)))){
          // At small sizes a single temporal pass costs less on the CPU.
          if(!options.transparent&&!['cpu','default'].includes(studio.gpuBackend)&&width*height>=(blur>1?262144:1048576))
            gpu=gpuExposure(width,height,blur>1,!!temporal);
          if(!gpu)exposure=cpu();
        }
        await exportFrames({type,width,height,audio,clip:snapshot,progress,cancelled:stopped,stamp,options,directory,
          draw:async(n,canvas)=>{
            frame=n;sample(step,end);
            const cuts=resolved.markers.filter(m=>m.camera);
            const camera=pose.find(t=>t.kind==='camera')?.values;
            const reset=resetExposure(cuts,previous,n,step,previousCamera,camera);
            previousCamera=camera;
            previous=n;
            let poses=[pose],times;
            if(blur>1){
              // Reuse the prepared Rust rig across shutter samples. At the clip edges and
              // on camera cuts, hold the center pose for the unavailable half.
              const delta=shutter/blur,holdLeft=n===start||cuts.some(m=>m.frame===n);
              const holdRight=n===end,left=holdLeft?blur/2:0,right=holdRight?blur/2:0;
              const first=n+(left+.5-blur/2)*delta,count=blur-left-right;
              const samples=Array.from({length:count},(_,i)=>{
                const at=first+i*delta;
                return live.sample(at,null,true)??sampleAnimation(windowAt(at),at);
              });
              if(preCut&&pose.some(p=>p.kind==='camera')){
                for(const sub of samples)if(!sub.some(p=>p.kind==='camera'))
                  sub.push({kind:'camera',target:'view',values:preCut});
              }
              poses=[...Array(left).fill(pose),...samples,...Array(right).fill(pose)];
              // Physics and ocean time follow the same shutter as the pose.
              // A resume gap resets history, but it is not a camera cut.
              if(animatedTime)times=[...Array(left).fill(n),...samples.map((_,i)=>first+i*delta),...Array(right).fill(n)];
            }
            let signature=String(n);
            if(!animatedTime){
              const keys=poses.map(p=>JSON.stringify(p));
              if(keys.every(k=>k===keys[0])){poses.length=1;keys.length=1;}
              signature=keys.join('\n');
            }
            if(signature===last&&!temporal&&!options.matte)return true;
            retry:for(;;){
              const ctx=(exposure||gpu)&&canvas.getContext('2d',gpu?{}:{willReadFrequently:true});
              let image;
              for(const [i,p] of poses.entries()){
                pose=p;
                if(times)frame=times[i];
                await display();
                frame=n;
                if(stopped())throw Error('已停止导出');
                const quota=j=>Math.floor(j*options.samples/poses.length);
                await capture.draw(canvas,Math.max(1,quota(i+1)-quota(i)),reset,i,poses.length);
                if(gpu){
                  try{
                    gpu.sample(canvas,i,poses.length);
                    if(i===poses.length-1)gpu.finish(ctx,temporal,reset);
                  }catch(error){
                    // Replay this entire shutter on CPU, never a partial sum.
                    console.warn('动画后处理改用 Rust',error);
                    gpu.dispose();gpu=null;exposure=cpu();
                    continue retry;
                  }
                }else if(ctx){
                  image=ctx.getImageData(0,0,width,height);
                  if(blur>1)exposure.add(image.data,1/poses.length);
                }
              }
              if(exposure){
                exposure.finish(image.data,temporal,reset);
                ctx.putImageData(image,0,0);
              }
              break;
            }
            last=signature;
            if(options.matte)return capture.finishMatte();
          }});
      }finally{gpu?.dispose();exposure?.dispose();capture.close();}
    }finally{exporting=false;if(!disposed)seek(id===projectId?before:frame,'all');}
  }
  function sceneSelection(){
    const element=project.sceneElement;
    const target=element?.kind==='light'?['light',element.id]:element?.kind==='camera'?['camera','view']:['object',project.scene?.activeLabel];
    const token=JSON.stringify([target,element?.id]);
    if(focus===token)return;
    focus=token;
    if(!target[1]||playing||exporting)return;
    select(...target);
    if(element?.kind==='camera'&&!api.pending){
      const shot=doc().paint.renderBookmarks?.find(b=>b.id===element.id)?.camera||doc().paint.renderCamera;
      if(shot)api.draft(packCamera(shot),true);
    }
  }
  const unsubscribe=project.subscribe(e=>{
    if(e.kind==='project')sync();
    if(e.kind==='scene'||e.kind==='sceneElement'){sync();sceneSelection();}
  });
  function patchTrack(t,patch){
    const dest=clip.tracks.find(o=>same(o,t));
    if(!dest||(!('locked' in patch||'solo' in patch||'muted' in patch)&&protect(dest)))return;
    write({...clip,tracks:clip.tracks.map(x=>x===dest?{...x,...patch}:x)});
  }
  function batchEdit(opts,ids=selection){
    try{
      if(!ids.size&&!opts.clipboard)return;
      if(exporting||busyWrite())return;
      const {next,selected}=editSelectedKeys(clip,ids,opts);
      return write(next,opts.at??frame,selected);
    }catch(e){error(e);}
  }
  function removeChannel(index){
    const k=key();
    if(!k||!hasChannel(k,index)||protect())return;
    return batchEdit({remove:true},new Set([keyId(current,frame,index)]));
  }

  function transform(v){tool=tool===v?'':v;preview();tell('tool');}
  const keys=e=>{
    if(exporting||e.defaultPrevented||compositionKey(e)||document.querySelector('dialog[open],.custom-select.open,.motion-range-fields:popover-open'))return;
    const target=e.composedPath()[0];
    // Property rails and workspace tabs navigate with arrows on keydown.
    // Leave navigation to the focused control before the timeline captures it.
    if(target.closest?.('[role=toolbar],[role=tablist]')&&
        ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
    if(target.closest?.('input,textarea,select,[contenteditable],[role=textbox],dialog,[role=listbox],[role=menu],.custom-select,.area-menu,.area-corner,.area-restore'))return;
    if(e.key==='Escape'||((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='z')){
      for(const cancel of cancelHandlers)if(cancel()){
        e.preventDefault();e.stopImmediatePropagation();return;
      }
    }
    // Follow the pointer between editors, retaining keyboard-only navigation
    // when the pointer is outside them. Fields and menus already own their keys.
    const area=document.querySelector('.editor-area:hover')??target.closest?.('.editor-area');
    let editor=api;
    for(const [handle,sheet] of sheetHandlers){
      if(handle(e,area)){
        e.preventDefault();e.stopImmediatePropagation();return;
      }
      if(area?.contains(sheet.canvas))editor=sheet;
    }
    const local=area?.dataset.editor==='timeline';
    const inspector=area?.dataset.editor==='motion';
    if(!local&&!inspector&&(!document.querySelector('[data-workspace="animation"]')||area&&area.dataset.editor!=='viewport'))return;
    if((!area||e.key===' ')&&target.closest?.('button,summary,[role=button]'))return;
    const k=e.key.toLowerCase();
    const mod=e.ctrlKey||e.metaKey;
    if((local||inspector)&&api.pending&&(k==='escape'||mod&&!e.shiftKey&&!e.altKey&&k==='z')){
      e.preventDefault();e.stopImmediatePropagation();api.restorePending();return;
    }
    if(inspector){
      // The inspector has no selection of its own. Never promote a key here
      // to a whole-animation edit, even with a focused graph behind it.
      if(!mod&&!e.shiftKey&&(k==='i'||e.code==='KeyI')){
        const field=area.querySelector('[data-motion-axis]:hover')||target.closest?.('[data-motion-axis]');
        e.preventDefault();e.stopImmediatePropagation();
        if(field&&area.contains(field)&&!e.repeat&&!field.querySelector('input:disabled')){
          const axis=Number(field.dataset.motionAxis);
          if(e.altKey)removeChannel(axis);else save([axis]);
        }
        return;
      }
      if(!mod&&['delete','backspace','a'].includes(k)){
        e.preventDefault();e.stopImmediatePropagation();return;
      }
      if(!['escape',' ','arrowup','arrowdown','arrowleft','arrowright'].includes(k))return;
    }
    let shortcut;
    if(e.altKey){
      if(!local||mod||e.shiftKey||!(k==='a'||e.code==='KeyA'))return;
      shortcut=()=>api.setSelection(new Set());
    }
    else if(local&&mod&&!e.shiftKey&&k==='c')shortcut=()=>editor.copy();
    else if(local&&mod&&k==='v')shortcut=()=>editor.paste();
    else if(mod)return;
    else if(local&&!e.shiftKey&&k==='a')shortcut=()=>editor.selectAll();
    else if(k==='escape'&&playing)shortcut=()=>api.seek(playOrigin);
    else if(k==='escape'&&posePreview)shortcut=()=>api.previewPose(null);
    else if(k==='escape')shortcut=()=>{selection=new Set();tool='';preview();tell('escape');};
    else if(!local&&!bindingEdit&&current.kind==='bone'&&['g','r'].includes(k))shortcut=()=>transform(k==='g'?'translate':'rotate');
    else if(!local&&current.kind==='ik'&&k==='g')shortcut=()=>transform('translate');
    else if(!local&&current.kind==='object'&&['g','r','s'].includes(k))shortcut=()=>transform(({g:'translate',r:'rotate',s:'scale'})[k]);
    // A playhead on a diamond does not select it. Consume an empty Delete
    // here so it cannot fall through to the viewport's object deletion.
    else if(local&&['delete','backspace'].includes(k))shortcut=()=>editor.batchEdit({remove:true});
    else if(k==='arrowleft'||k==='arrowright'){
      const dir=k==='arrowleft'?-1:1;
      shortcut=e.shiftKey?()=>api.boundary(dir):()=>api.jump(dir,false);
    }
    else if(!e.shiftKey&&(k==='arrowup'||k==='arrowdown'))shortcut=()=>editor.jump(k==='arrowup'?-1:1);
    const fn=shortcut||(k===' '?play:k==='i'?editor.save:null);
    if(fn){e.preventDefault();e.stopImmediatePropagation();if(!e.repeat||k.startsWith('arrow'))fn();}
  };
  window.addEventListener('keydown',keys,true);
  const api={get frame(){return frame;},get clip(){return clip;},get playing(){return playing;},get current(){return current;},
    get mode(){return mode;},get parent(){return parent;},get loop(){return loop;},get exporting(){return exporting;},
    get missing(){return missing;},get dirty(){return !!draft;},get document(){return doc();},
    changed(i){return !!draft&&!!rest&&draft[i]!==rest[i];},
    get pending(){return !!draft&&!!rest&&draft.some((v,i)=>v!==rest[i]);},
    keyPending(){
      if(!api.pending||writing||exporting)return;
      return save(draft.flatMap((v,i)=>v!==rest[i]?[i]:[]));
    },
    restorePending(){
      if(api.pending&&!writing&&!exporting)seek(frame,'all');
    },
    get snap(){return snap;},set snap(v){snap=v;},
    get joints(){return joints;},
    get bindingEdit(){return bindingEdit;},
    setBindingEdit(on){if(bindingEdit!==on){bindingEdit=on;preview();}},
    get pose(){return draft?[...pose.filter(p=>!same(p,current)),{...current,values:draft}]:pose;},
    title,entries,values,initial,track,key,keyPose,select,write,save,changeKey,play,stop,output,sync,
    playClip({start,end}){
      stop();seek(start);playRange([start,end]);
    },
    audio,getView,error,preview,
    get soundIndex(){return Math.min(soundIndex,Math.max(0,audioTracks(clip).length-1));},
    focusSound(i){soundIndex=i;tell('sound');},
    get posePreview(){return posePreview?.asset??null;},
    previewPose(asset){
      if(exporting)return;
      stop();
      if(asset){
        if(draft)return error(Error('请先为当前修改插帧'));
        try{
          // A pose inserts at most one FK and one IK key per joint. Near
          // capacity let Rust check the complete edited timeline as usual.
          const source=resolved??clip;
          const budget=source.tracks.reduce((n,t)=>n+t.keys.length,0)+2*(source.bones?.length??0);
          const part=windowAt&&budget<=capacity.keys?windowAt(frame):source;
          const pose=sampleAnimation(applyPose(part,frame,asset),frame);
          // A seek or project revision clears this one-frame preview.
          posePreview={asset,pose};
        }catch(e){return error(e);}
      }else posePreview=null;
      preview();tell('pose');
    },
    patchTrack,batchEdit,transform,
    get auto(){return auto;},get tool(){return tool;},get trail(){return trail;},
    toggleAuto(){auto=!auto;tell('tool');},
    toggleTrail(){trail=!trail;preview();tell('tool');},
    get selection(){return selection;},
    get hasClipboard(){return !!clipboard.length;},
    get saving(){return !!writing;},
    setSelection(set){selection=set;tell('selection');},
    selectAll(){selection=new Set(clip.tracks.filter(t=>!t.locked).flatMap(t=>t.keys.map(k=>keyId(t,k.frame))));tell('selection');},
    copy(ids=selection){if(ids.size)clipboard=splitKeys(clip,ids,true).picked;},
    paste(offset,filter){
      if(!clipboard.length)return error(Error('请先选择并复制关键帧'));
      const items=filter?filter(clipboard):clipboard;
      if(!items.length)return error(Error('剪贴板中没有当前通道的关键帧'));
      const start=items.reduce((n,p)=>Math.min(n,p.key.frame),Infinity);
      batchEdit({clipboard:items,offset:offset??frame-start});
    },

    edit(v,indices,done=true){
      if(exporting||protect())return;
      if(!rest)rest=values().slice();
      const limits=track()?.limits;
      if(limits){
        v=v.slice();
        limits.forEach(([a,b],i)=>v[i+3]=Math.min(b,Math.max(a,v[i+3])));
      }
      api.draft(v);
      if(auto&&done&&indices.length)save(indices);
    },
    toggleChannel(i){
      if(protect())return;
      if(!draft&&key()&&hasChannel(key(),i))removeChannel(i);
      else save([i]);
    },
    seek(n){
      if(exporting)return;
      stop();
      // A clamped step or a second click on the playhead is not a frame change.
      seek(n,'frame',!!draft&&editFrame(n)===frame);
    },
    boundary(direction){
      const [start,end]=clip.preview??[clip.start,clip.end];
      api.seek(direction<0?start:end);
    },
    jump(direction,keyOnly=true,axis){
      if(exporting)return;
      if(!keyOnly)return api.seek(frame+direction);
      const keys=track()?.keys;
      const next=direction<0?keys?.findLast(k=>k.frame<frame&&hasChannel(k,axis)):keys?.find(k=>k.frame>frame&&hasChannel(k,axis));
      if(next)api.seek(next.frame);
    },
    setMode(value){mode=value;if(key())changeKey({interpolation:value});else tell();},
    setParent(value){
      if(protect())return;
      parent=value;
      if(track())patchTrack(track(),{parent:value||undefined});else save();
    },toggleLoop(){loop=!loop;tell('play');},
    draft(v,viewOnly=false){
      if(exporting||protect())return;
      stop();
      if(!rest&&!viewOnly)rest=values().slice();
      draft=v;preview();tell('draft');
    },
    capture(){api.draft(packCamera(camera()));},
    turntable(){
      if(clip.end===clip.start)return error(Error('请先增加结束帧'));
      if(clip.tracks.some(t=>t.kind==='object'&&t.target==='*'&&t.locked))return error(Error('整个模型的轨道已锁定'));
      select('object','*');
      let next={...clip,tracks:clip.tracks.filter(t=>!same(t,current))};
      for(const [n,z] of [[clip.start,0],[clip.end,360*(clip.end-clip.start)/(clip.end-clip.start+1)]]){
        const v=unit.slice();v[5]=z;next=keyed(next,current,{frame:n,values:v,interpolation:'linear'});
      }
      write(next,clip.start);
    },
    cancel(){cancelled=true;controller?.abort();},
    onCancelGesture(fn){cancelHandlers.add(fn);return ()=>cancelHandlers.delete(fn);},
    onSheetKey(fn,sheet){sheetHandlers.set(fn,sheet);return ()=>sheetHandlers.delete(fn);},
    attach(fn){listeners.add(fn);return ()=>{listeners.delete(fn);if(!listeners.size){
      disposed=true;stop();live?.close();audio.dispose();unsubscribe();api.cancel();window.removeEventListener('keydown',keys,true);
      previousView?.animationTools?.(null);previousView?.setAnimationPaint(null);previousView?.animationFrame(null);
    }};},
    get disposed(){return disposed;}
  };
  queueMicrotask(sync);
  return api;
}
