import {spawnBlenderWorker,stopOwnedWorker} from './owned-worker.mjs';
import {once} from 'node:events';
import {readPreviewReplies} from './paint-live-reply.mjs';
import {cyclesViewRequest,leaseCyclesViewMaterial} from './paint-cycles-view.mjs';
import {cyclesViewportLimits} from './public/cycles-limits.mjs';
import {read} from './store.mjs';
import {createCyclesSessionProtocol} from './public/uv-selection-geometry.mjs';

const active=new Map(),retired=new Set(),limit=2,idle=12_000,frameWait=1200;
const tokenPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const error=(message,status)=>Object.assign(Error(message),{status});
export const interactiveCyclesAvailable=process.platform==='darwin'&&process.env.ARACHNE_CYCLES_INTERACTIVE!=='0';

function identity(projectId,token){
  if(!tokenPattern.test(token||''))throw error('Cycles 视口会话编号无效',400);
  return projectId+':'+token;
}

function wake(session){
  for(const callback of session.waiters)callback();
}

function touch(session){
  clearTimeout(session.idleTimer);
  session.idleTimer=setTimeout(()=>void close(session),idle).unref();
}

function retire(id){
  retired.add(id);
  if(retired.size>128)retired.delete(retired.values().next().value);
}

async function close(session){
  if(session.closing)return session.closing;
  session.closing=(async()=>{
    active.delete(session.id);retire(session.id);
    clearTimeout(session.idleTimer);clearTimeout(session.startTimer);
    session.controller.abort();wake(session);
    if(session.child&&session.child.exitCode===null&&session.child.signalCode===null){
      const exited=once(session.child,'close').catch(()=>{});
      stopOwnedWorker(session.child);
      await exited;
    }
    await session.pump?.catch(()=>{});
    for(const lease of session.leases.values())lease.release();
    session.protocol.close();
  })();
  return session.closing;
}

function fail(session,message){
  if(session.controller.signal.aborted)return;
  session.error=message;
  wake(session);
}

function receive(session,event,image){
  if(session.controller.signal.aborted)return;
  if(event.kind==='error'){fail(session,event.message||'交互 Cycles 渲染失败');return;}
  if(event.kind==='applied'){
    for(const key of event.released){
      session.leases.get(key)?.release();
      session.leases.delete(key);
    }
    return;
  }
  if(event.kind!=='frame')return;
  const frame=event.frame;
  if(read(session.projectId).revision!==frame.revision)return;
  if(!image.length)throw Error('Cycles 视口未返回画面');
  if(!session.protocol.publish(frame))return;
  clearTimeout(session.startTimer);
  session.frame={image,...frame,mapResolution:cyclesViewportLimits[frame.quality].size};
  wake(session);
}

function startWorker(session,request){
  const child=session.child=spawnBlenderWorker('cycles-session',[],{request});
  session.startTimer=setTimeout(()=>{
    if(!session.frame&&!session.error&&!session.controller.signal.aborted){
      fail(session,'Blender 交互视口启动超时，请确认 Mac 图形会话可用');
      stopOwnedWorker(child);
    }
  },45_000).unref();
  let diagnostics='';
  const debug=process.env.ARACHNE_CYCLES_DEBUG==='1';
  child.stderr.on('data',chunk=>{
    diagnostics=(diagnostics+chunk).slice(-2200);
    if(debug)process.stderr.write(chunk);
  });
  child.on('error',()=>fail(session,'无法启动 Blender 交互视口'));
  const consume=readPreviewReplies((_id,_kind,payload)=>{
    const separator=payload.indexOf(10);
    if(separator<0)throw Error('Cycles 视口返回了无效的事件');
    const line=payload.toString('utf8',0,separator);
    if(debug)console.log(line);
    const event=session.protocol.event(line);
    if(event)receive(session,event,payload.subarray(separator+1));
  });
  child.stdout.on('data',chunk=>{
    if(session.controller.signal.aborted||session.error)return;
    try{consume(chunk);}
    catch(e){fail(session,e.message);stopOwnedWorker(child);}
  });
  child.once('close',(code,signal)=>{
    consume.close();
    fail(session,session.error||
      ['Blender 交互视口已退出 ('+(signal||code)+')',diagnostics.trim().split(/\r?\n/).at(-1)].filter(Boolean).join(' · '));
  });
}

function updateWorker(session,listBakes){
  if(session.pump)return;
  session.pump=(async()=>{
    const signal=session.controller.signal;
    while(!signal.aborted&&!session.error&&session.sent<session.latest.sequence){
      const next=session.latest,key=next.doc.revision+':'+next.quality;
      let lease=session.leases.get(key);
      if(!lease){
        lease=await leaseCyclesViewMaterial(next.doc,next.quality,{signal,listBakes});
        if(signal.aborted||session.latest.doc.revision!==next.doc.revision||session.latest.quality!==next.quality){
          lease.release();continue;
        }
        session.leases.set(key,lease);
      }
      const desired=session.latest,doc=desired.doc,{stage}=lease;
      const config={source:stage.source,sourceHash:stage.sourceHash,color:stage.color,channels:stage.channels,texture:stage.texture,
        nodeMaterial:stage.nodeMaterial,renderLighting:doc.paint.renderLighting,renderVisibility:doc.paint.renderVisibility,
        renderAppearance:doc.paint.renderAppearance,renderOptics:doc.paint.renderOptics};
      const {sequence,settings,quality,hiddenObjects,paused}=desired;
      const command={sequence,revision:doc.revision,config,settings,quality,hiddenObjects,paused};
      session.protocol.register(sequence,key);
      if(!session.child)startWorker(session,command);
      else await new Promise((resolve,reject)=>session.child.stdin.write(
        JSON.stringify(command)+'\n',error=>error?reject(error):resolve()));
      session.sent=sequence;
    }
  })().catch(e=>fail(session,e.message)).finally(()=>{
    session.pump=null;
    if(!session.controller.signal.aborted&&!session.error&&session.sent<session.latest.sequence)updateWorker(session,listBakes);
  });
}

export function updateCyclesSession(doc,raw,listBakes){
  const id=identity(doc.id,raw.token);
  let session=active.get(id);
  if(raw.close===true){if(session)void close(session);else retire(id);return;}
  if(retired.has(id))throw error('Cycles 视口会话已结束',410);
  if(!interactiveCyclesAvailable)throw error('本机交互 Cycles 视口不可用',501);
  if(raw.revision!==doc.revision)throw error('工程修订已变化',409);
  if(!Number.isSafeInteger(raw.sequence)||raw.sequence<1||typeof raw.paused!=='boolean')
    throw error('Cycles 视口命令无效',400);
  const request=cyclesViewRequest(raw);
  if(!session){
    if(active.size>=limit)throw error('两个交互 Cycles 视口已在使用',503);
    session={id,projectId:doc.id,controller:new AbortController(),leases:new Map(),
      waiters:new Set(),sent:0,latest:null,protocol:createCyclesSessionProtocol()};
    active.set(id,session);
  }
  touch(session);
  if(session.error)throw error(session.error,502);
  if(!session.protocol.target(raw.sequence,doc.revision,raw.paused))return;
  session.latest={...request,sequence:raw.sequence,doc,paused:raw.paused};
  updateWorker(session,listBakes);
}

export async function cyclesSessionFrame(projectId,token,after,signal){
  const session=active.get(identity(projectId,token));
  if(!session)throw error('Cycles 视口会话已结束',404);
  touch(session);
  const current=()=>session.error||session.controller.signal.aborted||
    session.protocol.hasFrame(after);
  if(!current()&&!signal.aborted)await new Promise(resolve=>{
    const stop=()=>{
      clearTimeout(timer);session.waiters.delete(check);
      signal.removeEventListener('abort',stop);resolve();
    };
    const check=()=>{if(current())stop();};
    const timer=setTimeout(stop,frameWait);
    session.waiters.add(check);signal.addEventListener('abort',stop,{once:true});
  });
  if(session.error)throw error(session.error,502);
  if(!current()||session.controller.signal.aborted||signal.aborted)return null;
  return session.frame;
}

export async function stopCyclesSessions(){
  await Promise.allSettled([...active.values()].map(close));
}
