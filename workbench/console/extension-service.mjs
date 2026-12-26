import {parameterChoices} from './extension-actions.mjs';
import {nativePolicy} from './extension-package.mjs';
import {openExtensions} from './extension-manager.mjs';
import {executeExtension,modelSource} from './extension-runtime.mjs';
import {ensure} from './update-format.mjs';
import {aepCatalog} from './plugins/agent/aep.mjs';
import path from 'node:path';
import fs from 'node:fs/promises';

function surfaceAssets({revision,source,paint}){
  return {revision,materials:[source.material,...Object.keys(paint.textureSets??{})],
    images:Object.keys(paint.assets??{}),documents:Object.keys(paint.imageDocuments??{})};
}

export async function extensionService({root,data,origin,read,body,send,notify,agent,onChange,trusted,onExecution}){
  const manager=await openExtensions(root,data);
  const vehicleIndex=path.join(data,'.extensions','wt-assets-index.json');
  const busy=new Map();
  // Legacy CLI callers only send --if-revision. Keep their most recent
  // preview per command for this workbench session, never plugin payloads.
  const cliPreviews=new Map();
  const switching=new Set();
  const switches=new Set(['approve','restore','rollback','enable','disable','remove']);
  async function host(command,context){
    if(command==='agent.status')return agent.status(context.doc.id);
    if(command==='serial-ocr.inspect'||command==='wt-skin.inspect'||command==='wt-protect.inspect')return surfaceAssets(context.doc);
    if(command==='art-ballot.inspect'||command==='wt-assist.inspect')return surfaceAssets(context.doc);
    if(command==='photo-studio.inspect')return surfaceAssets(context.doc);
    if(command==='neural-render.inspect')return {engine:'oidn-detail',upscale:'native',water:true,
      options:['--neural-material','--neural-water','--neural-detail','--neural-stability',
        '--neural-relief','--neural-relief-strength','--neural-waves']};
    if(command==='physics.inspect')return {modes:['cloth','particles','shallow-water'],output:['obj','mdd'],collision:'heightfield'};
    if(command==='mmd.inspect')return {enabled:true,formats:['pmx','vmd','vpd'],fps:30};
    if(command==='video.inspect')return context.doc.composition??null;
    throw Error('未注册的宿主命令');
  }
  async function run(input,abort,req,parent,modelResponse){
    const id=String(input.command).split('.')[0];
    ensure(!switching.has(id)&&!switching.has('*'),'正在切换插件，请稍后再试');
    ensure(!busy.has(id),'插件任务正在运行');
    busy.set(id,abort);
    const signal=parent?AbortSignal.any([parent,abort.signal]):abort.signal;
    try{
      signal.throwIfAborted();
      if(modelResponse)return await modelSource(manager,input,modelResponse,signal,vehicleIndex);
      const module=req&&!manager.get(id)?.active?trusted?.(id):undefined;
      const target=module?{enabled:key=>key===id&&module.enabled,isOfficial:key=>key===id,
        get:key=>key===id?{active:{manifest:module.direct.manifest,digest:module.hash}}:undefined}:manager;
      const route=module?(command,ctx)=>{
        module.assertCurrent();
        return module.direct.execute(command,{...ctx,hash:module.hash});
      }:host;
      const result=await executeExtension(target,input,{previews:req&&!req.headers.origin?cliPreviews:null,read,host:route,signal,origin,
        notify:(...args)=>notify(req,...args)});
      if(req&&!req.headers.origin)onExecution?.(result,module?id:'aep.'+id,target.get(id)?.active?.manifest.name);
      return result;
    }finally{busy.delete(id);}
  }
  async function handle(req,res){
    ensure(req.method==='POST'&&req.headers['content-type']?.split(';')[0]==='application/json','请用本机工作台或 CLI 操作');
    const ui=req.headers.origin==='http://'+req.headers.host&&req.headers['x-arachne-panel']==='extensions';
    ensure(ui||(!req.headers.origin&&req.headers['x-arachne-client']==='arachne-cli'),'请从插件中心操作');
    const abort=new AbortController(),{signal}=abort;
    res.once('close',()=>{if(!res.writableEnded)abort.abort();});
    const input=await body(req,40*1024*1024);
    ensure(input&&typeof input.action==='string','无效的插件请求');
    if(input.action==='choices'){
      const entry=manager.get(input.id)?.active;
      const check=()=>ensure(ui&&entry&&typeof input.project==='string'&&/^[\w-]{1,100}$/.test(input.project)&&entry.digest===input.packageDigest&&manager.enabled(input.id)&&
        manager.get(input.id)?.active===entry&&read(input.project).revision===input.revision,'插件或工程已变化，请重新打开面板');
      check();
      await nativePolicy({manifest:entry.manifest,official:manager.isOfficial(input.id)},signal);
      const result=await parameterChoices(read(input.project),entry.manifest);
      check();
      return send(res,200,result);
    }
    if(input.action==='panel'){
      const entry=manager.get(input.id)?.active;
      ensure(ui&&entry&&entry.digest===input.packageDigest&&manager.enabled(input.id)&&entry.manifest.panel,'面板未启用');
      const pkg=await manager.bytes(entry);
      return send(res,200,{html:Buffer.from(pkg.files[entry.manifest.panel],'base64').toString('utf8')});
    }
    if(input.action==='run'||input.action==='model-source'){
      const result=await run(input,abort,req,undefined,input.action==='model-source'?res:null);
      if(!res.destroyed&&!res.writableEnded)send(res,200,result);
      return;
    }
    if(input.action==='cancel'){
      busy.get(input.id)?.abort();return send(res,200,{cancelled:busy.has(input.id)});
    }
    // Reserve the affected component before the first await. Downloads only
    // stage a package and must not block an already approved version.
    const global=input.action==='setup'||input.action==='recover';
    const key=global?'*':switches.has(input.action)?input.id:null;
    if(key){
      ensure(!switching.has(key)&&(global?busy.size===0:!busy.has(key)),'请先等待插件操作完成');
      switching.add(key);
    }
    try{
      const result=await manager.manage(input,ui,signal);
      if(ui&&input.action==='remove'&&input.id==='wt-assets')await fs.rm(vehicleIndex,{force:true});
      if(key&&!manager.enabled('agent'))agent?.stop();
      if(!['catalog','list','inspect'].includes(input.action))
        await onChange?.(input.action,input.id??result.id);
      if(!res.destroyed)send(res,200,result);
    }finally{if(key)switching.delete(key);}
  }
  return {handle,enabled:manager.enabled,moduleFile:manager.moduleFile,...aepCatalog(manager),
    preview:(input,signal)=>run({...input,preview:true},new AbortController(),null,signal),
    stop(){for(const abort of busy.values())abort.abort();}};
}
