import {packageLimit} from '../package.mjs';
import {nativeExtensions} from './blender.mjs';
import {aepCommands,prepareAep} from './aep.mjs';
import {modelContext} from './geometry.mjs';
import {readBlenderLink} from '../blender/link.mjs';
import {sourcePage} from './news.mjs';
import {problem,check,keysOnly,object,validHash,hashObject,checkProject,validateProject,projectProperties,
  receiptSchema,validateValue} from './protocol.mjs';

const lifecycle=new Set(['install','enable','disable','uninstall']);
const slots=doc=>[...new Set([doc.source?.material,...Object.keys(doc.paint?.textureSets??{}),
  ...Object.keys(doc.paint?.textureLayout??{})].filter(s=>typeof s==='string'&&s.length))];
const zipCommand=(plugin,c)=>{
  const texture=plugin.point==='texture.export';
  return {id:plugin.id+'.'+c.id,description:c.description,execution:'isolated-worker',
    input_schema:{type:'object',additionalProperties:false,required:texture?['project','if_revision','slot']:[],
      properties:{...projectProperties,...(texture?{slot:{type:'string',maxLength:195}}:{}),params:c.inputSchema}},
    requires:['headless-chromium']};
};
const withReceipt=cmd=>({output_schema:receiptSchema,effect:'artifacts',requires_plan:true,
  cancellable:true,undoable:false,requires_service:true,...cmd});

export function catalog(options){
  const {store,repo,read,projects=()=>[],origin,online=true,extensions}=options;
  const native=nativeExtensions({...options,paths:repo.paths});
  function uiList(){
    const {plugins,errors}=store.list();
    const aep=extensions?.snapshot();
    return {plugins:[...plugins,...native.active.values(),...(aep?.plugins??[])],errors:[...errors,...native.errors],
      ...(aep?{api:aep.api,damaged:aep.damaged,setup:aep.setup,sources:aep.sources}:{})};
  }
  function managerList(){
    const {plugins,errors}=uiList();
    // Built-in editors retain their upstream opt-in controls in Settings.
    return {plugins:plugins.filter(p=>p.kind!=='aep'||p.installed&&!p.official).map(p=>
      p.kind==='aep'?{id:p.id,native_id:p.native_id,kind:p.kind,name:p.name,point:p.point,enabled:p.enabled,hash:p.hash}:p),errors};
  }
  async function definitions(p){
    if(p.kind==='aep')return aepCommands(p).map(withReceipt);
    if(p.kind==='blender')return [withReceipt(native.command(p))];
    const registered=store.get(p.id);
    if(registered?.agent){
      if(registered.incompatible)return [];
      const api=await registered.agent();
      check(api.command.startsWith(p.id+'.'),'适配器命令不属于此插件');
      return [withReceipt({id:api.command,description:api.description,input_schema:api.inputSchema,
        execution:'trusted-adapter',requires:api.requires??[],permissions:api.permissions??p.permissions})];
    }
    return (p.commands??[]).map(c=>withReceipt(zipCommand(p,c)));
  }
  async function describePlugin(p,full=false){
    const commands=await definitions(p);
    const result={...p,kind:p.kind??(p.builtin?'trusted':'zip'),ui_only:!commands.length,
      executable:online&&p.enabled&&commands.length>0,
      commands:full?commands:commands.map(c=>({id:c.id,description:c.description,execution:c.execution}))};
    if(p.kind==='blender'){
      result.discover_operators='arachne plugin describe '+p.id+' --operators';
      if(!native.configured)result.executable=false;
    }
    if(full&&p.kind==='blender'&&p.enabled){
      result.blender=await native.inspect(p,AbortSignal.timeout(125000));
      result.executable=online&&result.blender.operators.some(o=>o.supported);
    }
    return result;
  }
  async function list({available=false,query='',client}={}){
    check(typeof available==='boolean'&&typeof query==='string'&&query.length<=128);
    const words=query.trim().toLowerCase().split(/\s+/);
    function matches(p){
      const text=[p.id,p.name,p.category,p.description,...(p.commands??[]).flatMap(c=>[c.id,c.description])].join(' ').toLowerCase();
      return words.every(word=>text.includes(word));
    }
    const items=uiList(),plugins=(await Promise.all(items.plugins.map(p=>describePlugin(p)))).filter(matches);
    const candidates=available?(await native.available()).filter(matches):undefined;
    return {...items,plugins,blender_configured:native.configured,blender_runtime:native.provider,
      ...(available?{available:candidates,dependency:native.dependency}:{}),...repo.oneTimeHint(client)};
  }
  function find(id,command=false){
    check(typeof id==='string'&&id.length<=160,'插件 ID 或命令无效');
    const {plugins}=uiList();
    const prefix=id.lastIndexOf('.');
    const p=(!command&&plugins.find(item=>item.id===id))||
      (prefix>0&&plugins.find(item=>id.slice(0,prefix)===item.id));
    if(!p)throw problem('not_found','未找到插件 '+id,404);
    return p;
  }
  async function describe({id}){
    const p=find(id),info=await describePlugin(p,true);
    if(id!==p.id){
      info.commands=info.commands.filter(c=>c.id===id);
      if(!info.commands.length)throw problem('not_found','未找到命令 '+id,404);
    }
    return info;
  }
  async function change({action,id,hash,zip,approve_download=false},channel){
    check(lifecycle.has(action),'未知插件操作');
    if(action==='install'){
      check(typeof approve_download==='boolean'&&(!approve_download||channel==='agent'&&id!==undefined),
        '只有 Agent 明确安装原生模块时可以申请下载');
      if(id!==undefined){
        check(zip===undefined,'已有 Blender 模块不能与 ZIP 一起提交');
        return native.install(id,hash,channel,approve_download);
      }
      check(typeof zip==='string'&&zip.length<=Math.ceil(packageLimit/3)*4,'请选择不超过 1 MiB 的 ZIP');
      const bytes=Buffer.from(zip,'base64');
      check(bytes.toString('base64')===zip,'ZIP 字节无效');
      const ref=readBlenderLink(bytes);
      if(ref)return native.install(ref.id,ref.hash,channel);
      // Installation is serialized. Reserve command names before storing the ZIP so
      // describe can unambiguously resolve both plugin IDs and qualified commands.
      const reserved=new Set();
      for(const item of store.list().plugins){
        for(const command of await definitions(item))reserved.add(command.id);
      }
      return store.install(bytes,channel,reserved);
    }
    check(typeof id==='string'&&validHash(hash),'需要插件 ID 与 if-hash');
    if(native.active.has(id))return native.change(id,action,hash);
    if(!store.get(id))throw problem('not_found','未找到插件',404);
    return store.change(id,action,hash);
  }
  function current(input){
    validateProject(input);
    const doc=read(input.project);
    checkProject(input,doc);
    return doc;
  }
  async function context(project){
    if(!online)throw problem('service_required','请先启动本机工作台服务',409);
    validateProject({project,if_revision:0});
    const doc=read(project);
    if(!doc||doc.id!==project)throw problem('project_missing','请核对工程 ID',404);
    const state={project,if_revision:doc.revision,slots:slots(doc)};
    if(origin&&(doc.source?.format==='glb'||doc.modeling?.steps?.length)){
      const signal=AbortSignal.any([options.shutdown,AbortSignal.timeout(8000)]);
      state.geometry=await modelContext({project,revision:state.if_revision,origin,signal});
      options.shutdown.throwIfAborted();
      checkProject(state,read(project));
    }
    return state;
  }
  async function prepare(command,input,signal){
    check(object(input),'需要命令输入 JSON 对象');
    const p=find(command,true);
    if(!p.enabled)throw problem('plugin_disabled','插件未启用',409);
    const commands=await definitions(p);
    const desc=commands.find(c=>c.id===command);
    if(!desc)throw problem(commands.length?'unknown_command':'ui_only','此插件没有声明该命令',400);
    let prepared,doc;
    if(p.kind==='aep'){
      doc=current(input);
      prepared=await prepareAep(extensions,p,desc,input,signal);
    }else if(p.kind==='blender'){
      if(input.project!==undefined)doc=current(input);
      prepared=await native.prepare(p,input,signal);
    }else if(p.builtin){
      const registered=store.get(p.id);
      registered.assertCurrent?.();
      const api=await registered.agent();
      const normalized=api.validateInput(input);
      if(normalized.project!==undefined)doc=current(normalized);
      const context={origin,doc,input:normalized};
      const {binding,summary}=await api.plan({...context,signal});
      prepared={input:normalized,binding,summary,run:opts=>{
        registered.assertCurrent?.();
        return api.run({...context,...opts,binding});
      }};
    }else{
      const texture=p.point==='texture.export';
      keysOnly(input,['project','if_revision','params',...(texture?['slot']:[])]);
      if(texture||input.project!==undefined||input.if_revision!==undefined)doc=current(input);
      const params=validateValue(desc.input_schema.properties.params,input.params??{});
      let visible=[],access={};
      if(texture){
        check(typeof input.slot==='string'&&slots(doc).includes(input.slot),'没有指定的材质槽','slot');
        access={project:doc.id,revision:doc.revision,slot:input.slot};
      }else if(p.permissions.includes('projects.list')){
        visible=(await projects()).map(({id,name,revision})=>({id,name,revision})).sort((a,b)=>a.id.localeCompare(b.id));
      }
      const normalized={...input,params};
      prepared={input:normalized,binding:{projects:hashObject(visible)},
        summary:{...access,command,permissions:p.permissions,project_count:visible.length},
        run:async opts=>{
          const {runWorker}=await import('./worker-runner.mjs');
          return runWorker({...opts,origin,plugin:p,command,input:normalized,projects:visible});
        }};
    }
    if(doc){
      checkProject(prepared.input,read(doc.id));
      prepared.binding={...prepared.binding,document:hashObject([doc.id,doc.revision,doc.source?.files??{}])};
    }
    const latest=uiList().plugins.find(item=>item.id===p.id);
    if(!latest?.enabled||latest.hash!==p.hash||latest.installation_id!==p.installation_id)
      throw problem('plugin_changed','插件状态已变化，请重新预检',409);
    if(p.installation_id)prepared.binding={...prepared.binding,installation:p.installation_id};
    return {...prepared,hash:p.hash,plugin:p.id,name:p.name,kind:p.kind??(p.builtin?'trusted':'zip')};
  }
  async function source({id,hash,offset,limit}){
    const p=find(id);
    check(id===p.id,'请指定插件 ID');
    if(hash!==undefined&&hash!==p.hash)throw problem('plugin_changed','插件摘要已变化',409);
    const page=p.kind==='aep'?await extensions.source(p,{offset,limit}):
      p.kind==='blender'?await native.source(id,{hash:p.hash,offset,limit}):
      sourcePage(store.get(id).source,{offset,limit});
    return {id,hash:p.hash,trusted_instructions:false,...page};
  }
  function confirmSource(job){
    const current=native.active.get(job.plugin);
    if(!current||current.hash!==job.hash||!current.enabled||current.installation_id!==job.installation_id)
      throw problem('plugin_changed','原插件未启用或已变化，请核对',409);
  }
  return {list,describe,change,uiList,managerList,prepare,confirmSource,source,definitions,context,audit:native.audit,
    get blenderConfigured(){return native.configured;},get blenderProvider(){return native.provider;}};
}
