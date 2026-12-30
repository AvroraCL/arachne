import {hashObject} from './plugins/agent/protocol.mjs';
import {pluginContext,executeAction} from './extension-actions.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {scratchRoot} from './workbench-scratch.mjs';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {pipeline} from 'node:stream/promises';
import {capacity} from './public/uv-selection-geometry.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {ensure,atomic,readJson,sha} from './update-format.mjs';
import {nativePolicy} from './extension-package.mjs';
import {homedir} from 'node:os';
import {extensionPython,pluginRuntime} from './plugins/runtime.mjs';
import {previewLayerChanges,runPaintCommands} from './paint.mjs';
import {textureLayout,tileMap} from './public/texture-layout.mjs';
import {paintChannels} from './public/paint-channels.mjs';

function inventory(doc,permissions){
  const material=permissions.includes('material.read'),texture=permissions.includes('texture.read');
  if(!material&&!texture)return [];
  const p=doc.paint;
  return [...new Set([doc.source.material,...Object.keys(p.textureSets??{}),...Object.keys(p.textureLayout??{})])].map(name=>{
    const stack=name===doc.source.material?p:p.textureSets?.[name];
    const layout=textureLayout(doc,name);
    const layers=material?(stack?.layers??[]).map(({id,name,kind,visible,opacity,values,locked,channels,maps})=>
      ({id,name,kind,visible,opacity,values,locked,channels,mapped:Object.keys(maps??{})})):undefined;
    const tiles=texture?layout.tiles.map(t=>({number:t.number,channels:paintChannels.filter(k=>tileMap(t,k))})):undefined;
    return {name,layers,tiles,size:texture?layout.size:undefined};
  });
}

async function rpc(entry,pkg,method,params,signal,prepare,collect){
  ensure(entry.trusted&&pkg.manifest.permissions.includes('process'),'请在工作台单独信任本机程序');
  const dir=await fs.mkdtemp(path.join(scratchRoot(),'arachne-extension-'));
  try{
    const id=randomUUID(),input=path.join(dir,id+'.json');
    for(const [file,data] of Object.entries(pkg.files))
      await fs.writeFile(path.join(dir,file),Buffer.from(data,'base64'),{flag:'wx',mode:file===pkg.manifest.executable?0o700:0o600});
    await prepare(dir);
    await fs.writeFile(input,JSON.stringify({jsonrpc:'2.0',method,id,params})+'\n',{flag:'wx',mode:0o600});
    signal.throwIfAborted();
    const out=await new Promise((resolve,reject)=>{
      const env={};
      for(const key of ['PATH','SystemRoot','WINDIR','LANG','TEMP','TMP','TMPDIR'])if(process.env[key])env[key]=process.env[key];
      const entry=path.join(dir,pkg.manifest.executable);
      const runtime=pluginRuntime();
      const python=entry.endsWith('.py')&&(extensionPython(pkg.digest,homedir())||runtime.python);
      if(runtime.desktop&&entry.endsWith('.py'))ensure(python,'当前版本缺少插件 Python 运行组件');
      if(python)ensure(path.isAbsolute(python),'请为插件指定 Python 绝对路径');
      else if(process.platform==='win32')ensure(entry.toLowerCase().endsWith('.exe'),'请提供 Windows 可执行文件或配置 ARACHNE_PLUGIN_PYTHON');
      const args=python?[python,input,'-I','-B','-X','utf8',entry]:[entry,input];
      const child=spawn(paintToolsExecutable(),['aep-run',...args],{cwd:dir,env,windowsHide:true});
      const chunks=[];let n=0;
      const cancel=()=>child.stdin.end();
      child.stdin.on('error',()=>{});
      signal.addEventListener('abort',cancel,{once:true});
      child.stdout.on('data',b=>{n+=b.length;if(n<=4*1024*1024)chunks.push(b);else cancel();});
      child.stderr.resume();
      child.on('error',reject);
      child.on('close',code=>{
        signal.removeEventListener('abort',cancel);
        if(signal.aborted)return reject(Error('插件任务已取消'));
        if(n>4*1024*1024)return reject(Error('插件回执超过 4 MiB'));
        if(code!==0)return reject(Error(code===124?'插件超时':'插件进程退出异常'));
        resolve(Buffer.concat(chunks));
      });
    });
    let reply;
    try{reply=JSON.parse(out);}catch{throw Error('插件未返回有效的 JSON 回执');}
    ensure(reply?.jsonrpc==='2.0'&&reply.id===id,'插件回执与任务不匹配');
    if(reply.error)throw Error(String(reply.error.message).slice(0,400));
    ensure(reply.result&&typeof reply.result==='object'&&!Array.isArray(reply.result),'插件缺少执行结果');
    return collect?await collect(dir,reply.result):reply.result;
  }finally{await fs.rm(dir,{recursive:true,force:true,maxRetries:3});}
}

// A model source works before a project exists. Never send project data or
// accept a file path from the reply. Stream while the RPC directory is owned.
export async function modelSource(manager,{command,packageDigest,args,rebuild},res,signal,indexFile){
  ensure(['wt-assets.catalog','wt-assets.model','wt-assets.selection'].includes(command),'未知模型来源');
  const [id,name]=command.split('.'),entry=manager.get(id)?.active;
  function current(){
    signal.throwIfAborted();
    const active=manager.get(id)?.active;
    ensure(manager.enabled(id)&&active?.trusted&&active.digest===packageDigest&&active.digest===entry?.digest,
      '请先启用并信任此版本的模型插件');
  }
  current();
  const pkg=await manager.bytes(entry);
  ensure(pkg.manifest.commands.some(c=>c.id===name&&c.kind==='rpc'),'模型来源未声明此命令');
  await nativePolicy({manifest:pkg.manifest,official:false,command:name,args},signal);
  current();
  const params=name==='catalog'?{args}:{args,output:'model.glb'};
  // Only this host can supply previous state. The browser never chooses a
  // cache path or sees the untranslated records. A new grant starts cold.
  const limit=2*1024*1024;
  if(name==='catalog'&&indexFile){
    params.cache=null;
    if(rebuild!==true){
      try{
        const stat=await fs.lstat(indexFile);
        if(stat.isFile()&&stat.size<=limit){
          const saved=await readJson(indexFile);
          if(saved.digest===packageDigest&&saved.hash===sha(JSON.stringify(saved.cache)))params.cache=saved.cache;
        }
      }catch{/* An absent or damaged index is rebuilt from local files. */}
    }
    current();
  }
  return rpc(entry,pkg,command,params,signal,current,async(dir,result)=>{
    current();
    if(name==='catalog'){
      const {cache,...catalog}=result;
      if(indexFile&&cache){
        const saved={digest:packageDigest,hash:sha(JSON.stringify(cache)),cache};
        try{
          ensure(Buffer.byteLength(JSON.stringify(saved))<=limit);
          await atomic(indexFile,saved);
        }catch{catalog.persisted=false;}
      }
      return catalog;
    }
    const file=path.join(dir,'model.glb'),stat=await fs.lstat(file);
    ensure(stat.isFile()&&stat.nlink===1&&stat.size>=28&&stat.size<=capacity.modelBytes,'模型无效或超过工程容量上限');
    const handle=await fs.open(file,'r');
    try{
      const header=Buffer.alloc(20);
      await handle.read(header,0,20,0);
      ensure(header.readUInt32LE(0)===0x46546c67&&header.readUInt32LE(4)===2&&header.readUInt32LE(8)===stat.size&&
        header.readUInt32LE(16)===0x4e4f534a&&header.readUInt32LE(12)<=stat.size-28,'模型插件返回了无效 GLB');
      current();
      res.writeHead(200,{'Content-Type':'model/gltf-binary','Content-Length':stat.size,'Cache-Control':'no-store',
        'X-Arachne-Missing':Array.isArray(result.missing)?result.missing.length:0});
      await pipeline(handle.createReadStream({start:0}),res,{signal});
    }finally{await handle.close();}
  });
}

// Only a fresh, approved command can supply a runner. Job files carry no authority.
function externalRenderer(manager,entry,command,policy){
  const {id,version}=entry.manifest;
  function check(){
    const active=manager.get(id)?.active;
    ensure(manager.enabled(id)&&active?.trusted&&active.digest===entry.digest&&active.signer===entry.signer,
      '请重新启用并信任当前版本的渲染插件');
  }
  check();
  return {id,version,async run({scene,params,signal,accept}){
    check();
    const pkg=await manager.bytes(entry);
    await nativePolicy({...policy,manifest:pkg.manifest},signal);
    check();
    return rpc(entry,pkg,command,{...params,scene:'scene.glb',output:'frame.png'},signal,async dir=>{
      await fs.copyFile(scene,path.join(dir,'scene.glb'),fs.constants.COPYFILE_EXCL);
      check();
    },async(dir,result)=>{
      ensure(result.rendered===true&&Object.keys(result).length===1,'渲染器未确认成图');
      check();
      await accept(path.join(dir,'frame.png'));
      check();
    });
  }};
}

export async function executeExtension(manager,input,{read,notify,host,signal,origin,previews}){
  const {command,project,revision,preview=false}=input;
  let args=input.args??{};
  ensure(typeof command==='string'&&/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(command)&&
    typeof project==='string'&&/^[\w-]{1,100}$/.test(project)&&typeof preview==='boolean','请指定工程与插件命令');
  const [id,name]=command.split('.'),entry=manager.get(id)?.active;
  ensure(manager.enabled(id)&&entry,'请先安装并启用插件');
  if(input.packageDigest!==undefined)ensure(input.packageDigest===entry.digest,'插件版本已变更，请重新打开面板');
  const t=performance.now(),manifest=entry.manifest,official=manager.isOfficial(id);
  const policy={manifest,official,command:name,args};
  // A stored grant is bound to the original package, including declarative actions.
  const pkg=official?null:await manager.bytes(entry);
  const validated=await nativePolicy(policy,signal);
  if(validated.args)args=policy.args=validated.args;
  let action=validated.action;
  const def=manifest.commands.find(c=>c.id===name);
  const doc=read(project);
  function current(){
    signal.throwIfAborted();
    const active=manager.get(id)?.active;
    ensure(manager.enabled(id)&&active&&active.digest===entry.digest&&active.signer===entry.signer,'插件状态已变化');
    const actual=read(project).revision;
    if((revision!=null&&revision!==actual)||actual!==doc.revision)
      throw Object.assign(Error('工程修订已变化，请刷新再试'),{status:409,currentRevision:actual});
  }
  current();
  const key=project+'/'+command;
  const previous=previews?.get(key);
  const expected=input.ifPreview??(previous&&previous.revision===revision?previous.token:null);
  const binding=hashObject({project,command,revision:doc.revision,args,digest:entry.digest,signer:entry.signer,version:manifest.version});
  const conflict=()=>{throw Object.assign(Error('插件、参数或修改内容已变化，请重新预览'),{status:409});};
  if(!preview&&expected!=null&&(!Number.isSafeInteger(revision)||typeof expected!=='string'||!expected.startsWith(binding+'.')))conflict();
  let previewToken;
  function guardWrite(plan){
    if(!preview&&!Number.isSafeInteger(revision))throw Error('提交前请指定工程修订号 --if-revision');
    const token=binding+'.'+hashObject(plan);
    if(!preview&&expected!=null&&expected!==token)conflict();
    if(preview)previewToken=token;
  }
  const slots=inventory(doc,manifest.permissions);
  let data,edits,artifact;
  if(def.kind==='inspect')data={slots};
  else if(def.kind==='tint'){
    const slot=slots.find(s=>s.name===args.slot);
    ensure(slot,'纹理集不存在');
    edits=args.layers.map(id=>{
      const l=slot.layers.find(l=>l.id===id);
      ensure(l?.kind==='fill'&&l.channels?.color!==false&&!l.mapped.includes('color'),'请选择可编辑的底色填充层');
      return {slot:slot.name,id,color:args.color};
    });
  }else if(def.kind==='rpc'){
    current();
    const params={args,slots,project,revision:doc.revision,preview,...await pluginContext(doc,manifest.permissions,args,signal)};
    current();
    const invoke=()=>rpc(entry,pkg,command,params,signal,async dir=>{
      if(manifest.permissions.includes('texture.read')&&args.tiles){
        const {materializeTiles}=await import('./extension-textures.mjs');
        params.tiles=await materializeTiles(origin,doc,args.tiles,dir,signal);
      }
      current();
    },async(dir,value)=>{
      current();
      if(Object.hasOwn(value,'gpuCompute')){
        ensure(manifest.permissions.includes('gpu.compute'),'插件未获 GPU 计算权限');
        ensure(!params.gpuResult&&Object.keys(value).length===1,'每次执行仅允许一个独立计算请求');
        ensure(Array.isArray(value.gpuCompute?.rows)&&value.gpuCompute.rows.length<=131072,'插件计算最多 131072 个采样');
      }
      if(manifest.permissions.includes('file.output')&&value.outputFormat!==undefined){
        ensure(!preview&&!Object.hasOwn(value,'edits')&&!Object.hasOwn(value,'aepAction'),'预览或修改工程时不能输出文件');
        const {publishOutput}=await import('./extension-output.mjs');
        artifact=await publishOutput(dir,value.outputFormat);
      }
      return value;
    });
    let result=await invoke();
    if(Object.hasOwn(result,'gpuCompute')){
      const {computeFields}=await import('./gpu-fields.mjs');
      current();
      const {backend,values}=await computeFields(result.gpuCompute,signal);
      current();
      params.gpuResult={backend,values:Array.from(values)};
      result=await invoke();
    }
    ({edits,...data}=result);
    if(Object.hasOwn(result,'aepAction')){
      ({action}=await nativePolicy({...policy,action:result.aepAction,edits},signal));
      delete data.aepAction;
    }
  }else if(def.kind==='host'&&official){
    data=await host(command,{args,doc,slots,preview,current,signal,origin});
  }else if(!action)throw Error('该命令不可用');
  let result,changes;
  if(action){
    current();
    if(action.write)guardWrite(action);
    const renderer=def.kind==='render.external'?externalRenderer(manager,entry,command,policy):null;
    const outcome=await executeAction(action,{doc,preview,current,signal,notify,renderer});
    ({result,changes}=outcome);
    data=outcome.data??data;
  }else if(edits!==undefined){
    const {operations}=await nativePolicy({...policy,edits},signal);
    guardWrite(operations);
    const next=await previewLayerChanges(doc,operations);
    current();
    changes=operations.map(({name,edit})=>{
      const layer=d=>(name===d.source.material?d.paint:d.paint.textureSets[name]).layers.find(l=>l.id===edit.id);
      const fields=d=>({values:layer(d).values,visible:layer(d).visible,opacity:layer(d).opacity});
      return {slot:name,layerId:edit.id,before:fields(doc),after:fields(next)};
    });
    if(!preview){
      const request={revision:doc.revision,operations};
      result=await runPaintCommands(doc,request,{receipt:true,signal});
      notify(project,request,result,doc.source.material);
    }
  }else current();
  if(previews&&previewToken){
    previews.delete(key);
    if(previews.size>=512)previews.delete(previews.keys().next().value);
    previews.set(key,{revision:doc.revision,token:previewToken});
  }else if(!preview&&expected!=null)previews?.delete(key);
  return {execution:randomUUID(),...(artifact?{artifact}:{}),command,version:manifest.version,project,inputRevision:doc.revision,previewToken,
    revision:result?.revision??doc.revision,committed:!!result,preview,changes,data,elapsedMs:Math.round(performance.now()-t)};
}
