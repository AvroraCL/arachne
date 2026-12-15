import {spawn} from 'node:child_process';
import {constants} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {absolute,nativeCatalog,problem} from './catalog.mjs';
import exporters from './exporters.json' with {type:'json'};

const worker=path.join(import.meta.dirname,'worker.py');
const sizeLimit=256*1024*1024;
const object=value=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
const scalar=value=>typeof value==='boolean'||(Number.isFinite(value)&&Math.abs(value)<=1e7);
const index=value=>Number.isSafeInteger(value)&&value>=0&&value<10000000;
const fields={
  scene:v=>['input','empty','cube','ring','pair','metarig','armature','curves','camera'].includes(v),
  mode:v=>['OBJECT','EDIT_MESH','EDIT_CURVE','POSE'].includes(v),
  activeIndex:index,
  selection:v=>['active','all'].includes(v),
  vertices:v=>Array.isArray(v)&&v.length>0&&v.length<=8192&&v.every(index)
};

function validate(id,operator,params,context,input){
  const exporter=Object.entries(exporters).find(([module,profile])=>
    id==='blender.'+module&&profile.operator===operator)?.[1];
  if(typeof operator!=='string'||!/^[a-z][a-z0-9_]{0,60}\.[a-z][a-z0-9_]{0,60}$/.test(operator)||
    !exporter&&/^(wm|script|console|preferences|import|export|import_\w+|export_\w+)\./.test(operator))
    throw problem('请选择插件自己的后台操作符');
  if(!object(context)||Object.entries(context).some(([k,v])=>!Object.hasOwn(fields,k)||!fields[k](v))||
    (context.scene&&Boolean(input)!==(context.scene==='input')))throw problem('无效的 Blender 场景、模式或选区');
  if(!object(params)||Object.keys(params).length>128)throw problem('无效的 Blender 参数');
  if(exporter&&(Object.keys(params).length||context.mode&&context.mode!=='OBJECT'))
    throw problem('此导出操作只接受工作台固定设置和物体模式');
  for(const [key,value] of Object.entries(params)){
    if(!/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(key)||/^(constructor|prototype|filepath|filename|directory|path|command|script|python|code|expression)$/i.test(key)||
      !(scalar(value)||typeof value==='string'&&/^[a-zA-Z0-9_ +.-]{1,96}$/.test(value)||
        Array.isArray(value)&&value.length>0&&value.length<=32&&value.every(scalar)))
      throw problem('参数只接受有限数值、布尔值、定长向量或插件声明的枚举');
  }
  return exporter;
}

function verifyGlb(bytes){
  // A GLB can contain external images/buffers even when its extension is .glb. Only stage self-contained input.
  try{
    const length=bytes.readUInt32LE(12),offset=20+length;
    if(bytes.length>sizeLimit||bytes.readUInt32LE(0)!==0x46546c67||bytes.readUInt32LE(4)!==2||bytes.readUInt32LE(8)!==bytes.length||
      bytes.readUInt32LE(16)!==0x4e4f534a||length%4||length>32*1024*1024||
      bytes.readUInt32LE(offset+4)!==0x004e4942||offset+8+bytes.readUInt32LE(offset)!==bytes.length)throw Error();
    const doc=JSON.parse(bytes.toString('utf8',20,offset),(key,value)=>{
      if(key.toLowerCase()==='uri')throw Error();
      return value;
    });
    if(doc.asset?.version!=='2.0'||doc.buffers?.length!==1||!doc.meshes?.length||
      !Number.isSafeInteger(doc.buffers[0].byteLength)||doc.buffers[0].byteLength<=0||
      doc.buffers[0].byteLength>bytes.readUInt32LE(offset))throw Error();
  }catch{throw problem('需要包含网格的自包含 GLB 2.0，不允许外部 URI');}
}

async function stageInput(input,dir,signal){
  if(!absolute(input)||path.extname(input).toLowerCase()!=='.glb')throw problem('输入应为工作台分配的 GLB 文件');
  const stat=await fs.lstat(input).catch(()=>null);
  if(!stat?.isFile()||stat.size>sizeLimit)throw problem('GLB 必须是小于等于 256 MiB 的普通文件');
  const bytes=await fs.readFile(input,{signal});
  verifyGlb(bytes);
  await fs.writeFile(path.join(dir,'input.glb'),bytes,{flag:'wx',signal});
}

async function checkOutput(output){
  if(!absolute(output)||!await fs.lstat(output).then(stat=>stat.isDirectory(),()=>false)||(await fs.readdir(output)).length)
    throw problem('需要宿主创建的空输出目录');
}

function validArtifact(name,bytes,size){
  const head=bytes.toString('ascii');
  switch(name){
    case 'result.blend':return head.startsWith('BLENDER');
    case 'result.stl':return size>84&&size===84+bytes.readUInt32LE(80)*50;
    case 'result.ply':return head.startsWith('ply')&&/element vertex [1-9]\d*/.test(head);
    case 'result.obj':return /^v /m.test(head)&&!/^mtllib /m.test(head);
    case 'result.fbx':return head.startsWith('Kaydara FBX Binary');
    case 'result.dxf':return head.includes('SECTION');
    case 'result.bvh':return head.startsWith('HIERARCHY');
    case 'result.chan':return /^1\t[-+\d.]+\t/.test(head);
    case 'result.mdd':return size>104&&bytes.readInt32BE(0)===24&&size===104+288*bytes.readUInt32BE(4);
    case 'result.pc2':return size>32&&head.startsWith('POINTCACHE2')&&bytes.readUInt32LE(28)===24&&size===32+288*bytes.readUInt32LE(16);
    default:return false;
  }
}

async function publish(dir,output,files,signal,exporter){
  const allowed=new Set(['result.blend','result.glb']);
  if(exporter)allowed.add(exporter.file);
  if(!Array.isArray(files)||files.length>allowed.size||new Set(files).size!==files.length||!files.includes('result.blend')||
    exporter&&!files.includes(exporter.file)||files.some(name=>!allowed.has(name)))throw problem('Blender 未返回有效的工程文件',502);
  await checkOutput(output);
  const copied=[];
  try{
    for(const name of files){
      signal?.throwIfAborted();
      const source=path.join(dir,name),target=path.join(output,name);
      const stat=await fs.lstat(source);
      if(!stat.isFile()||stat.nlink!==1||stat.size<12||stat.size>sizeLimit)throw problem('Blender 输出文件无效或超过 256 MiB',502);
      await fs.copyFile(source,target,constants.COPYFILE_EXCL);
      copied.push(target);
      if(name==='result.glb')verifyGlb(await fs.readFile(target,{signal}));
      else{
        const handle=await fs.open(target,'r');
        try{
          const {buffer}=await handle.read(Buffer.alloc(Math.min(stat.size,4096)));
          if(!validArtifact(name,buffer,stat.size))throw problem('Blender 输出文件头无效 '+name,502);
        }finally{await handle.close();}
      }
    }
    signal?.throwIfAborted();
  }catch(error){
    await Promise.all(copied.map(file=>fs.unlink(file)));
    throw error;
  }
}

function environment(executable,dir){
  const {SystemRoot,WINDIR,SystemDrive}=process.env;
  const env={
    SystemRoot,WINDIR,SystemDrive,LANG:'C.UTF-8',PYTHONNOUSERSITE:'1',PYTHONDONTWRITEBYTECODE:'1',
    PATH:process.platform==='win32'?[path.dirname(executable),path.join(SystemRoot,'System32')].join(';'):'/usr/bin:/bin',
    HOME:dir,USERPROFILE:dir,APPDATA:dir,LOCALAPPDATA:dir,TEMP:dir,TMP:dir,TMPDIR:dir,
    XDG_CONFIG_HOME:dir,XDG_CACHE_HOME:dir,XDG_DATA_HOME:dir,BLENDER_USER_RESOURCES:dir,
    MUV_CONSOLE_MODE:'true'
  };
  for(const key of ['CONFIG','SCRIPTS','DATAFILES','EXTENSIONS'])env['BLENDER_USER_'+key]=path.join(dir,key.toLowerCase());
  return env;
}

function launch(executable,dir,signal,timeoutMs){
  signal?.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const child=spawn(executable,['--background','--factory-startup','--disable-autoexec','--threads','2',
      '--python-exit-code','81','--python',worker],{
      cwd:dir,windowsHide:true,stdio:'ignore',env:environment(executable,dir)
    });
    let failure;
    function stop(error){
      failure??=error;
      child.kill('SIGKILL');
    }
    const abort=()=>stop(new DOMException('Blender 操作已取消','AbortError'));
    const timer=setTimeout(()=>stop(problem('Blender 后台操作超时，进程已终止',504)),timeoutMs);
    signal?.addEventListener('abort',abort,{once:true});
    child.once('error',()=>{failure??=problem('无法启动配置的 Blender 可执行文件',503);});
    child.once('close',code=>{
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
      if(failure)reject(failure);
      else if(code!==0)reject(problem('Blender 后台进程异常退出，退出码 '+code,502));
      else resolve();
    });
  });
}

export function createBlenderAdapter({executable,data,userRoots=[],extensions,timeoutMs=120000}){
  const {discover,stagePlugin,source,lookup}=nativeCatalog(executable,userRoots,extensions);
  if(!absolute(data)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1)throw problem('请配置有效的工作台目录和 Blender 运行时限');
  async function execute(action,{id,hash,signal,operator,params={},context={},input=null,output,onProgress}){
    signal?.throwIfAborted();
    let exporter;
    if(action==='run'){
      exporter=validate(id,operator,params,context,input);
      await checkOutput(output);
    }
    await fs.mkdir(data,{recursive:true});
    const dir=await fs.mkdtemp(path.join(data,'.blender-'));
    const owner=await fs.lstat(dir,{bigint:true});
    try{
      onProgress?.({progress:0.05,message:'正在核验插件与输入'});
      if(input!==null)await stageInput(input,dir,signal);
      const modules=path.join(dir,'modules');
      await fs.mkdir(modules);
      for(const folder of ['config','scripts','datafiles','extensions'])await fs.mkdir(path.join(dir,folder));
      const plugin=await stagePlugin(id,hash,modules,signal);
      const request={action,module:plugin.module,source:plugin.source,entry:plugin.entry,operator,params,context,input:input!==null,
        nativeExport:plugin.nativeExport===true};
      await fs.writeFile(path.join(dir,'request.json'),JSON.stringify(request),{signal,flag:'wx'});
      onProgress?.({progress:0.25,message:'正在 Blender 中注册并执行插件'});
      await launch(executable,dir,signal,timeoutMs);
      signal?.throwIfAborted();
      const file=path.join(dir,'response.json');
      const stat=await fs.lstat(file).catch(()=>null);
      if(!stat?.isFile()||stat.size>4*1024*1024)throw problem('Blender 未返回有效的操作结果',502);
      const response=JSON.parse(await fs.readFile(file,{encoding:'utf8',signal}));
      if(response.error)throw problem(response.error,response.statusCode===400?400:422);
      if(action==='run'){
        onProgress?.({progress:0.92,message:'正在校验 Blender 产物'});
        await publish(dir,output,response.files,signal,exporter);
      }
      return {...response,id,hash:plugin.hash,name:plugin.name};
    }finally{
      const current=await fs.lstat(dir,{bigint:true}).catch(error=>{if(error.code!=='ENOENT')throw error;});
      if(current?.isDirectory()&&current.dev===owner.dev&&current.ino===owner.ino)
        await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150});
    }
  }
  return {
    discover,source,lookup,
    describe:(id,{hash,signal}={})=>execute('describe',{id,hash,signal}),
    run:request=>execute('run',request)
  };
}
