import fs from 'node:fs';
import path from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createBlenderAdapter} from '../blender/index.mjs';
import {userAddonCatalog} from '../blender/catalog.mjs';
import {pluginRuntime} from '../runtime.mjs';
import {managedBlender} from '../blender/dependency.mjs';
import {modelEligibility} from './model-guard.mjs';
import {installation,provenance} from '../registry.mjs';
import {readRecord,writeRecord} from './storage.mjs';
import {check,problem,keysOnly,object,validHash,projectProperties,validateProject,validateValue} from './protocol.mjs';

const nativeId=id=>typeof id==='string'&&/^blender\.(?:user\.)?[a-z_][a-z0-9_]{0,90}$/.test(id);
const inputSchema={type:'object',additionalProperties:false,required:['operator'],properties:{
  ...projectProperties,operator:{type:'string'},params:{type:'object'},context:{type:'object',
    properties:{scene:{type:'string',enum:['input','empty','cube','ring','pair','metarig','armature','curves','camera']},
      mode:{type:'string',enum:['OBJECT','EDIT_MESH','EDIT_CURVE','POSE']},
      activeIndex:{type:'integer',minimum:0,maximum:9999999},selection:{type:'string',enum:['active','all']},
      vertices:{type:'array',minItems:1,maxItems:8192,items:{type:'integer',minimum:0,maximum:9999999}}},additionalProperties:false}
}};

export function nativeExtensions({data,paths,origin,blender,managed,shutdown}){
  let adapter=blender;
  const active=new Map(),cache=new Map(),errors=[];
  const privateRuntime=pluginRuntime();
  const userRoots=[path.resolve(data,'blender-addons'),...(process.env.ARACHNE_BLENDER_ADDON_ROOTS||'').split(path.delimiter).filter(Boolean)];
  let catalog;
  const users=()=>catalog??=userAddonCatalog(userRoots);
  const dependency=managed??managedBlender({root:path.dirname(paths.native)});
  const executable=()=>dependency.executable()||(!managed&&privateRuntime.blender);
  const configured=()=>Boolean(blender||executable());
  const provider=()=>blender?'injected':dependency.executable()?'managed':configured()?'development':
    dependency.supported?'on_demand':'unsupported';
  function runtime(){
    if(!configured())throw problem('blender_unavailable','此安装缺少 Blender 插件运行组件',409);
    return adapter??=createBlenderAdapter({executable:executable(),data,userRoots,
      extensions:dependency.executable()?dependency.extensions:undefined});
  }
  function add(meta,enabled){
    check(nativeId(meta.id)&&validHash(meta.hash)&&typeof meta.name==='string'&&typeof enabled==='boolean',
      'Blender 插件记录无效');
    const entry={id:meta.id,name:meta.name,version:meta.version,hash:meta.hash,source:meta.source,
      category:meta.category,description:meta.description,api:2,point:'blender.operator',
      permissions:['model.read','artifacts.write'],kind:'blender',enabled,builtin:false,...provenance(meta)};
    active.set(entry.id,entry);
    return entry;
  }
  for(const filename of fs.readdirSync(paths.native)){
    const id=filename.slice(0,-5);
    if(!filename.endsWith('.json')||!nativeId(id))continue;
    try{
      const meta=readRecord(paths.native,id);
      check(meta.id===id);
      add(meta,meta.enabled);
    }catch{errors.push('Blender 插件记录损坏 '+id);}
  }
  async function available(refresh=false){
    const installed=configured();
    const result=installed?await runtime().discover({refresh}):[...dependency.catalog,...await users().discover({refresh})];
    const known=new Map(dependency.catalog.map(item=>[item.id,item]));
    const managedRuntime=!installed||provider()==='managed';
    // 4.2+ ships many former add-ons separately. They remain discoverable
    // after the first download, even when their own archives are not cached.
    if(installed&&managedRuntime){
      const present=new Set(result.map(item=>item.id));
      for(const p of known.values())if(!present.has(p.id)&&dependency.pending?.(p.id))result.push(p);
    }
    return result.filter(p=>nativeId(p.id)).map(item=>{
      const extra=managedRuntime&&dependency.pending?.(item.id);
      const approved=active.get(item.id);
      return {...(known.get(item.id)?.hash===item.hash?known.get(item.id):{}),...item,installed:Boolean(approved),
        requires_download:!installed||!!extra,...(extra?{extension_download:extra}:{}),
        enabled:approved?.enabled===true,requires_review:!!approved&&(approved.requires_review||approved.hash!==item.hash)};
    });
  }
  async function lookup(id,signal){
    const host=runtime();
    return host.lookup?host.lookup(id,signal):(await available(true)).find(p=>p.id===id);
  }
  async function audit(){
    for(const [id,approved] of active){
      let present;
      try{if(configured())present=await lookup(id);}catch{}
      if(!present||present.hash!==approved.hash){
        active.set(id,{...approved,enabled:false,requires_review:true,observed_hash:present?.hash,
          observed_version:present?.version});
        errors.push(id+' 的运行组件不可用或文件已更新，请重新核对');
      }
    }
  }
  async function install(id,hash,channel,approved=false){
    check(nativeId(id)&&validHash(hash),'请指定本机插件 ID 和经过核对的 SHA-256');
    // An upgrade never inherits approval for a changed module. Re-register
    // only after a fresh hash check, always disabled.
    if(active.has(id)&&!active.get(id).requires_review)throw problem('conflict','插件已安装',409);
    const extension=(!configured()||provider()==='managed')&&dependency.pending?.(id);
    if(!configured()||extension){
      const candidate=id.startsWith('blender.user.')?await users().lookup(id,shutdown):dependency.catalog.find(p=>p.id===id);
      if(!candidate)throw problem('not_found','托管组件中没有此插件',404);
      if(candidate.hash!==hash)throw problem('plugin_changed','请先核对插件摘要',409);
      if(candidate.source!=='user'&&candidate.status!=='ready')throw problem('unsupported_operator','该模块没有可用的后台操作',409);
      if(!approved||channel!=='agent')throw problem('download_approval_required',
        '请先向用户询问是否允许下载所需的 Blender 组件和扩展，获准后使用 --approve-download',409,
        {dependency:configured()?extension:{...dependency.info,...(extension?{extension_download:extension}:{})},field:'approve_download'});
      await dependency.ensure(shutdown,id);
      adapter=undefined;
    }
    shutdown?.throwIfAborted();
    const item=await lookup(id,shutdown);
    shutdown?.throwIfAborted();
    if(!item)throw problem('not_found','找不到此 Blender 插件',404);
    if(hash!==item.hash)throw problem('plugin_changed','本机插件已变化，请重新核对摘要',409);
    const record={...item,...installation(channel),enabled:false};
    writeRecord(paths.native,id,record);
    cache.delete(id);
    return add(record,false);
  }
  async function change(id,action,hash){
    const current=active.get(id);
    if(!current)throw problem('not_found','本机插件尚未安装',404);
    if(hash!==current.hash)throw problem('plugin_changed','本机插件已变化，请刷新列表',409);
    if(action==='uninstall'){
      fs.unlinkSync(path.join(paths.native,id+'.json'));
      active.delete(id);cache.delete(id);
      return {id};
    }
    check(['enable','disable'].includes(action));
    if(action==='enable'){
      const found=await lookup(id);
      if(!found||found.hash!==hash)throw problem('plugin_changed','本机插件已变化，需要重新审批',409);
      if(active.get(id)!==current)throw problem('conflict','插件状态已变化',409);
    }
    const entry={...current,enabled:action==='enable'};
    if(entry.enabled){delete entry.requires_review;delete entry.observed_hash;delete entry.observed_version;}
    writeRecord(paths.native,id,entry);
    active.set(id,entry);cache.delete(id);
    return entry;
  }
  async function inspect(p,signal){
    if(!p.enabled)throw problem('plugin_disabled','请先启用此插件',409);
    const saved=cache.get(p.id);
    if(saved?.hash===p.hash&&Date.now()-saved.time<60000)return saved.value;
    const value=await runtime().describe(p.id,{hash:p.hash,signal});
    if(active.get(p.id)!==p)throw problem('plugin_changed','插件状态已变化',409);
    cache.set(p.id,{hash:p.hash,time:Date.now(),value});
    return value;
  }
  function command(p){
    return {id:p.id+'.run',description:'通过本机 Blender 对独立副本执行插件操作符',input_schema:inputSchema,
      execution:'blender-background',requires:['Blender'],model_input:'optional',project_write:'explicit_apply',
      apply:{command:'job apply',artifact:'result.glb',scope:'source_project_model',undoable:true,
        requires:['project','if_revision','confirm','key']}};
  }
  async function prepare(p,input,signal){
    keysOnly(input,['operator','project','if_revision','params','context']);
    if(input.project!==undefined||input.if_revision!==undefined)validateProject(input);
    check(typeof input.operator==='string'&&object(input.params??{})&&object(input.context??{}),'需要有效的操作符、参数和上下文');
    if(input.project)check(!input.context?.scene||input.context.scene==='input','已选工程时不能替换输入场景');
    else check(input.context?.scene!=='input','使用 input 场景必须指定工程');
    if((await lookup(p.id,signal))?.hash!==p.hash)
      throw problem('plugin_changed','插件文件已变化，请重新核对',409);
    const operator=(await inspect(p,signal)).operators.find(op=>op.id===input.operator);
    if(!operator)throw problem('unknown_operator','操作符不属于此插件');
    if(!operator.supported)throw problem('unsupported_operator',operator.reason||'此操作符需要交互界面');
    const options=input.params??{};
    validateValue(operator.params,options);
    validateValue(inputSchema.properties.context,input.context??{},'context');
    const context={...operator.context,...input.context,...(input.project?{scene:'input'}:{})};
    check(!context.vertices||context.mode==='EDIT_MESH','指定顶点时需要使用网格编辑模式');
    return {input,summary:{operator:operator.id,context,
      source:input.project?'project':'fixture',writes_project:false},
      binding:{operator:operator.id,hash:p.hash},run:async({output,onProgress,signal})=>{
        let scratch;
        try{
          let file=null;
          if(input.project){
            scratch=fs.mkdtempSync(path.join(paths.stage,'input-'));
            file=path.join(scratch,'current.glb');
            const r=await fetch(origin+'/api/projects/'+input.project+'/paint/model-glb',{
              method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
              body:JSON.stringify({revision:input.if_revision}),signal,redirect:'error'});
            if(!r.ok||r.headers.get('x-paint-revision')!==String(input.if_revision))
              throw problem('model_unavailable','无法读取该修订的模型，请确认工程类型和修订',409);
            await pipeline(Readable.fromWeb(r.body),fs.createWriteStream(file,{flags:'wx'}),{signal});
          }
          const result=await runtime().run({id:p.id,hash:p.hash,operator:input.operator,params:options,
            context:input.context??{},input:file,output,signal,onProgress});
          const target=result.files.includes('result.glb')?path.join(output,'result.glb'):null;
          return {...result,apply:await modelEligibility(file,target)};
        }finally{if(scratch)await fs.promises.rm(scratch,{force:true,recursive:true,maxRetries:5});}
      }};
  }
  const source=(id,opts)=>runtime().source(id,opts);
  return {get configured(){return configured();},get provider(){return provider();},
    get dependency(){return configured()?undefined:dependency.info;},
    active,errors,available,install,change,inspect,command,prepare,source,audit};
}
