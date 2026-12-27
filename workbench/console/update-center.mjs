import fs from 'node:fs/promises';
import path from 'node:path';
import {APP_VERSION} from './public/app-version.mjs';
import {uuid,ensure,channels,atomic,readJson,compare,state,stateFile,slotInfo,maxPackage} from './update-format.mjs';
import {stage,offlineIndex,discover,plan,mirror} from './update-transfer.mjs';

const defaults={channel:'stable',mode:'manual',locked:false,mirror:'',backup:''};
const empty={version:APP_VERSION,enabled:false,settings:defaults,phase:'idle',history:[]};
const option=s=>Object.fromEntries(Object.keys(defaults).map(k=>[k,s[k]??defaults[k]]));
export function updateCenter({host,dir,root,version=APP_VERSION,locate=discover,transfer=stage}){
  let job=null,offer=null,progress={phase:'idle'},mutating=false,revision=0;
  // Polling must not open state.json while Windows is replacing it. Queue only
  // the short JSON operations, never the download or slot verification.
  let stateIO=Promise.resolve();
  function serialize(operation){
    const current=stateIO.then(operation);
    stateIO=current.catch(()=>{});
    return current;
  }
  const read=()=>serialize(()=>state(dir));
  const save=s=>serialize(async()=>{await atomic(stateFile(dir),s);revision++;});
  const slots=path.join(dir,'slots');

  async function status(){
    const snapshot=revision,s=await read(),history=[];
    for(const id of ['base',...await fs.readdir(slots).catch(()=>[])]){
      if(id!=='base'&&!uuid.test(id)||id===s.active)continue;
      try{const {version,notes,channel}=await slotInfo(dir,host,id);history.push({id,version,notes,channel});}catch{/* unusable; never offer untrusted slots */}
    }
    const previous=history.find(item=>item.id===s.previous);
    const current=s.active!=='base'?await slotInfo(dir,host,s.active).catch(()=>null):null;
    const pending=history.find(item=>item.id===s.pending);
    // A concurrent commit can finish while enumerating history. Never pair
    // an old pending slot with the new idle state.
    if(snapshot!==revision)return status();
    const {metrics,...snapshotProgress}=progress;
    return {version,enabled:true,settings:option(s),problem:s.problem,history,previous,pending,current,
      checked:s.checked,busy:!!job,...snapshotProgress,...metrics?.(),offer:offer?.summary};
  }
  function start(work){
    const controller=new AbortController();
    job=controller;progress={phase:'check'};
    return work(controller.signal).then(()=>{progress={phase:'idle'};}).catch(e=>{
      const {received,total,retries,full}=progress;
      const resumable=!!total&&received<total&&!full&&!!offer;
      progress={received,total,retries,full,resumable,phase:controller.signal.aborted?'paused':'error',
        message:controller.signal.aborted?'已暂停':e.message};
    }).finally(()=>{job=null;});
  }
  function allowed(s,m){
    ensure(!s.locked&&!s.pending&&!s.trial,'请先解锁或取消待切换版本');
    ensure(compare(m.version,version)>0,'只允许升级，降级请切换到保留的版本');
    ensure(m.buildId!==host.buildId&&m.buildId!==s.active,'不可覆盖当前版本');
  }
  async function prepare(s,source,signal,full=false){
    const {m}=source;
    allowed(s,m);
    const report=(received,total,phase='download',details)=>{progress={phase,received,total,full,...details};};
    report(0,full||source.offline?m.length:source.summary.bytes);
    await transfer({...source,dir,root,signal,progress:report,full});
    signal.throwIfAborted();
    const current=await read();allowed(current,m);
    ensure(current.active===s.active&&current.channel===s.channel,'版本或渠道已变化');
    signal.throwIfAborted();
    current.checked=s.checked;
    current.pending=m.buildId;delete current.problem;await save(current);offer=null;
  }
  async function check(s,signal,automatic){
    offer=null;
    const found=await locate(host,option(s),signal,info=>{
      progress={phase:'retry',...info,retryAt:Date.now()+info.delay};
    }),{m}=found;
    const newer=compare(m.version,version)>0;
    const bytes=newer?(await plan(root,m,signal)).bytes:0;
    signal.throwIfAborted();
    offer={...found,summary:{version:m.version,notes:m.notes,bytes,total:m.length,newer}};
    s.checked=Date.now();
    if(automatic&&newer&&s.mode==='auto'&&!s.locked){
      // Commit the daily check together with the pending slot. An interrupted
      // download can resume on the next timer tick, except after a user pause.
      try{await prepare(s,offer,signal);}
      catch(error){
        if(signal.aborted){
          const current=await read();
          if(!current.pending)await save({...current,checked:s.checked});
        }
        throw error;
      }
    }else await save(s);
  }
  async function action(input,upload){
    if(input.action==='pause'){job?.abort();return;}
    ensure(!job&&!mutating,'正在处理更新');
    mutating=true;
    try{
      const s=await read();
      ensure(!s.trial,'正在确认工作台启动，请稍候');
      switch(input.action){
        case 'configure':{
          const {channel,mode,locked,mirror:primary,backup}=input;
          ensure(channels.includes(channel)&&['manual','check','auto'].includes(mode)&&typeof locked==='boolean');
          const settings={channel,mode,locked,mirror:mirror(primary),backup:mirror(backup)};
          if(channel!==option(s).channel||locked){delete s.pending;delete s.rollback;}
          if(!locked)delete s.problem;
          offer=null;await save({...s,...settings});break;
        }
        case 'check':start(signal=>check(s,signal,false));return;
        case 'download':case 'full':
          ensure(offer?.summary.newer,'请先检查更新');allowed(s,offer.m);
          start(signal=>prepare(s,offer,signal,input.action==='full'));return;
        case 'offline':{
          ensure(!s.locked&&!s.pending,'请先解锁或取消待切换版本');
          await fs.mkdir(dir,{recursive:true,mode:0o700});
          const tmp=await fs.mkdtemp(path.join(dir,'.import-')),offline=path.join(tmp,'package');
          try{
            await upload(offline,maxPackage);
            const m=await offlineIndex(offline,host,option(s).channel);allowed(s,m);
            start(signal=>prepare(s,{m,offline},signal).finally(()=>fs.rm(tmp,{recursive:true,force:true})));
          }catch(e){await fs.rm(tmp,{recursive:true,force:true});throw e;}
          return;
        }
        case 'cancel':delete s.pending;delete s.rollback;await save(s);break;
        case 'rollback':case 'switch':{
          ensure(!s.locked&&!s.pending,'请先解锁或取消待切换版本');
          const id=input.action==='rollback'?s.previous:input.id;
          ensure(id&&id!==s.active,'没有可切换的版本');
          await slotInfo(dir,host,id,true);
          s.pending=id;s.rollback=true;await save(s);break;
        }
        case 'clean':
          await fs.rm(path.join(dir,'cache'),{recursive:true,force:true});
          for(const [folder,prefix] of [[slots,'.stage-'],[dir,'.import-']]){
            for(const name of await fs.readdir(folder).catch(()=>[]))
              if(name.startsWith(prefix))await fs.rm(path.join(folder,name),{recursive:true,force:true});
          }
          break;
        case 'remove':
          ensure(uuid.test(input.id)&&![s.pending,s.previous,s.active,process.env.ARACHNE_BUILD_ID].includes(input.id),'必须保留当前、待切换及回滚版本');
          await fs.rm(path.join(slots,input.id),{recursive:true,force:true});break;
        default:throw Error('未知更新操作');
      }
      progress={phase:'idle'};
    }finally{mutating=false;}
  }
  async function auto(){
    if(job||mutating)return;
    const snapshot=revision,s=await read();
    if(snapshot===revision&&!job&&!mutating&&!s.pending&&!s.trial&&!s.locked&&['check','auto'].includes(s.mode)&&(!s.checked||Date.now()-s.checked>=86400000))
      return start(signal=>check(s,signal,true));
  }
  return {status,action,auto,stop:()=>job?.abort()};
}

export async function installedUpdates(data){
  const resources=process.env.ARACHNE_HOST_RESOURCES;
  if(resources&&process.env.ARACHNE_SERVICE_STDIN==='1'){
    const host=await readJson(path.join(resources,'build-info.json'));
    if(host.updateKey&&uuid.test(host.buildId)){
      const dir=path.join(path.dirname(data),'updates',host.buildId);
      return updateCenter({host,dir,root:path.resolve(import.meta.dirname,'../..')});
    }
  }
  return {status:()=>({...empty,message:resources?'此安装包未配置发布公钥':'源码工作台由 Git 管理，请在桌面版更新'}),
    action(){throw Error('更新仅适用于已配置发布公钥的桌面版');}};
}
