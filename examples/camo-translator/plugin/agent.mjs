// Trusted launcher only. Input never chooses a URL, a file path or an executable.
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createWriteStream,closeSync,openSync,writeFileSync} from 'node:fs';
import {lstat,mkdtemp,readdir,rename,rm} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath} from 'node:url';
import {promisify,isDeepStrictEqual} from 'node:util';
import {textureLayout,tileMap,sizes} from '../../../workbench/console/public/texture-layout.mjs';
import {plan as planRows} from './main.mjs';

export const command='camo.export';
export const description='从指定修订读取多个材质槽和 UDIM，校验贴图后生成 Camo 涂装、PNG 和可核查的回执。';
export const requires=['python','camo-translator-0.6'];
export const permissions=['texture.read.multiple','artifacts.write','camo.export'];
const channels=['color','metallic','roughness','normal'];
const scales=[20,28,36,44,52,60,68,76,84,92,100,110,120,130,140,150,160,170,180,190,200];
const name={type:'string',minLength:1,maxLength:195,pattern:'^(?![ -])(?!.*[. ]$)[^<>:"/\\\\|?*\\x00-\\x1f]+$'};
const properties={
  project:{type:'string',pattern:'^[A-Za-z0-9_-]{1,100}$'},
  if_revision:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER},
  camo_project:name,materials:{type:'array',minItems:1,maxItems:120,uniqueItems:true,items:name},
  channels:{type:'array',enum:[['color'],channels],default:['color']},
  normal:{type:'string',enum:['keep','flip-green'],default:'keep'},
  size:{type:'integer',enum:sizes,default:4096},camo_size:{type:['integer','null'],enum:[null,...sizes],default:null},
  legacy_scale:{type:'integer',enum:scales,description:'仅旧报告缺少缩放时必填。'},
  color_adjustment:{type:['string','null'],enum:[null,'a3-shadows','full-v2'],default:null},
  remove_vehicle_decals:{type:'boolean',default:false},
  allow_shared_layers:{type:'boolean',default:false,description:'允许缺少独立绑定的瓦片使用该材质槽的共享图层。'}
};
export const inputSchema={type:'object',additionalProperties:false,
  required:['project','if_revision','camo_project','materials'],properties};

function fail(code,message,fields={},status=400){
  throw Object.assign(Error(message.replace(/\s*\u00b7\s*/g,' ')),{code,status,...fields});
}
const validName=value=>typeof value==='string'&&Array.from(value).length<=195&&new RegExp(name.pattern).test(value)
  &&!/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(value);

export function validateInput(input){
  const invalid=field=>fail('invalid_input','Camo 参数无效 '+field,{field});
  if(!input||typeof input!=='object'||Array.isArray(input))invalid('input');
  for(const field of Object.keys(input))if(!Object.hasOwn(properties,field))invalid(field);
  const result={};
  for(const [field,schema] of Object.entries(properties)){
    if(!Object.hasOwn(input,field)&&field==='legacy_scale')continue;
    const value=Object.hasOwn(input,field)?input[field]:schema.default;
    if(field==='project'&&(typeof value!=='string'||!new RegExp(schema.pattern).test(value)))invalid(field);
    if(field==='if_revision'&&(!Number.isSafeInteger(value)||value<0))invalid(field);
    if(field==='camo_project'&&!validName(value))invalid(field);
    if(field==='materials'&&(!Array.isArray(value)||!value.length||value.length>schema.maxItems||
       !value.every(validName)||new Set(value.map(s=>s.toLowerCase())).size!==value.length))invalid(field);
    if(schema.type==='boolean'&&typeof value!=='boolean')invalid(field);
    if(schema.enum&&!schema.enum.some(option=>isDeepStrictEqual(option,value)))invalid(field);
    result[field]=Array.isArray(value)?[...value]:value;
  }
  return result;
}

function revision(input,actual){
  if(actual!==input.if_revision)fail('revision_mismatch','工程修订已变化，请重新计划',
    {expected:input.if_revision,actual},409);
}
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Plan from metadata alone. Never render, create an inbox, or touch the source project in a plan.
export function snapshot(raw,doc,source){
  const input=validateInput(raw);
  if(doc?.id!==input.project||!doc.paint)fail('invalid_project','需要选定的 Arachne 绘制工程');
  revision(input,doc.revision);
  const {report,project_sha256,report_sha256,cli_sha256}=source;
  const scale=report.scale??input.legacy_scale;
  if(scale==null)fail('missing_legacy_scale','旧报告缺少缩放，请明确提供 legacy_scale',{field:'legacy_scale'});
  if(report.scale!=null&&input.legacy_scale!==undefined)
    fail('unexpected_legacy_scale','报告已有缩放，禁止覆盖 legacy_scale',{field:'legacy_scale'});
  if(!scales.includes(scale))fail('invalid_report','报告中的缩放档位无效');
  const names=new Set([doc.source?.material,...Object.keys(doc.paint.textureSets??{}),
    ...Object.keys(doc.paint.textureLayout??{})]);
  const slots=report.slots;
  const selected=new Set(input.materials);
  for(const material of selected){
    if(!names.has(material)||slots.filter(s=>s.name===material).length!==1)
      fail('invalid_material','请核对工程和报告中的材质槽 '+material,{field:'materials'});
  }
  const destinations=new Set(slots.filter(s=>selected.has(s.name)).map(s=>s.game_texture?.toLowerCase()));
  const omitted=slots.filter(s=>!selected.has(s.name));
  const linked=omitted.filter(s=>s.game_texture&&destinations.has(s.game_texture.toLowerCase()));
  if(linked.length)fail('linked_material','还需包含共用游戏贴图的材质槽 '+linked.map(s=>s.name).join('、'));
  const host={id:doc.id,revision:doc.revision,layout(slot){
    const {size,tiles}=textureLayout(doc,slot);
    if(!sizes.includes(size)||new Set(tiles.map(t=>t.number)).size!==tiles.length)
      fail('invalid_layout','请检查纹理尺寸和瓦片编号 '+slot);
    return {size,tiles:tiles.map(t=>({number:t.number,channels:channels.filter(k=>tileMap(t,k))}))};
  }};
  let manifest;
  try{
    manifest=planRows(host,{report,hash:report_sha256},slots.map(s=>selected.has(s.name)?s.name:null),
      input.channels.length===4);
  }catch(error){fail(error.code||'invalid_layout',error.message);}
  const entries=[],shared=[];
  for(const row of manifest.rows){
    const tiles=textureLayout(doc,row.source).tiles;
    for(const channel of input.channels)for(const tile of row.tiles){
      const map=tileMap(tiles.find(t=>t.number===tile),channel);
      const entry={index:row.index,channel,tile,size:row.size};
      const location=row.source+' '+tile+' '+channel;
      if(map?.asset){
        const asset=doc.paint.assets?.[map.asset];
        if(!/^[a-f0-9]{64}$/.test(map.asset)||!asset||asset.sha256!==map.asset)
          fail('missing_texture','绑定资源缺失或没有有效的 SHA-256 '+location);
        if(asset.width!==row.size||asset.height!==row.size)
          fail('texture_size_mismatch','绑定 PNG 尺寸与纹理集不符 '+location);
        entry.asset=map.asset;
      }else if(map){
        if(!/^#[a-f0-9]{6}$/i.test(map.color))fail('invalid_texture','无效的纯色绑定 '+location);
        entry.color=map.color;
      }else{
        shared.push({material:row.source,tile,channel});
      }
      entries.push(entry);
    }
  }
  if(entries.length>4096)fail('too_many_textures','单个交接包最多支持 4096 张贴图，请分批导出');
  if(shared.length&&!input.allow_shared_layers){
    const sample=shared.slice(0,3).map(s=>s.material+' '+s.tile+' '+s.channel).join('、');
    fail('shared_layers_required',shared.length+' 处缺少独立绑定，包括 '+sample+'。如需共享图层，请显式设置 allow_shared_layers',
      {field:'allow_shared_layers',shared});
  }
  // Reused triangles can produce one additional base DDS per destination and
  // one shared camo DDS. The actual count comes from the CLI's export report.
  const camo=new Set(slots.filter(s=>selected.has(s.name)&&s.reused_triangles>0&&s.matched_uv2>0)
    .map(s=>s.game_texture.toLowerCase()));
  const estimate=2+destinations.size*(input.channels.length===4?2:1)+camo.size+(camo.size?1:0);
  const summary={project:doc.id,revision:doc.revision,camo_project:input.camo_project,vehicle:report.vehicle,
    materials:manifest.rows.map(r=>r.source),channels:input.channels,rows:manifest.rows,shared,
    skipped:omitted.map(s=>s.name),scale,png_count:entries.length,size:input.size,camo_size:input.camo_size??input.size,
    estimated_skin_count:estimate,estimated_file_count:estimate+entries.length+1,
    output:{skin:'skin/',png:'png/',receipt:'receipt.json'},
    normal:input.normal,color_adjustment:input.color_adjustment,remove_vehicle_decals:input.remove_vehicle_decals};
  const binding={project_sha256,report_sha256,cli_sha256,
    snapshot_sha256:hash({input,manifest,entries,shared_document:shared.length?hash(doc):null})};
  return {summary,binding,manifest,entries};
}

const execute=promisify(execFile);
const script=fileURLToPath(new URL('../agent_bridge.py',import.meta.url));
async function bridge(message,signal,stage){
  signal?.throwIfAborted();
  const python=process.env.ARACHNE_CAMO_PYTHON,settings=process.env.ARACHNE_CAMO_SETTINGS;
  if(!python||!isAbsolute(python)||!settings||!isAbsolute(settings))
    fail('camo_unavailable','请通过专用启动器配置 Camo 适配器',{},503);
  const args=['-B','-X','utf8',script,'--settings',settings];
  if(stage)args.push('--stage',stage);
  // Keep stdin open during export. EOF asks the Python adapter to stop its own
  // CLI child and wait for it, even if the workbench exits unexpectedly.
  const lifetime=AbortSignal.any([AbortSignal.timeout(960000),...(signal?[signal]:[])]);
  const task=execute(python,args,{signal:stage?undefined:lifetime,windowsHide:true,maxBuffer:8*1024**2});
  task.child.stdin.on('error',()=>{});
  const stop=()=>task.child.stdin.end();
  if(stage)lifetime.addEventListener('abort',stop,{once:true});
  task.child.stdin.write(JSON.stringify(message)+'\n');
  if(!stage)stop();
  try{
    const {stdout}=await task;
    lifetime.throwIfAborted();
    return JSON.parse(stdout);
  }catch(error){
    lifetime.throwIfAborted();
    let result;
    try{result=JSON.parse(error.stdout);}catch{}
    fail(result?.code??'camo_failed',result?.error??'本地 Camo 适配器执行失败',{},result?.code==='plan_changed'?409:422);
  }finally{lifetime.removeEventListener('abort',stop);stop();}
}

async function request(ctx,path='',body){
  const {origin,input,signal}=ctx;
  if(!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin))
    fail('invalid_origin','只允许当前本机工作台');
  const res=await fetch(origin+'/api/projects/'+input.project+path,{signal,cache:'no-store',redirect:'error',
    method:body?'POST':'GET',headers:{Origin:origin,...(body?{'Content-Type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined});
  if(res.status===204||res.status===409){
    await res.body?.cancel();
    fail('revision_mismatch','工程修订已变化，请重新计划',{},409);
  }
  if(!res.ok){await res.body?.cancel();fail('texture_read_failed','工作台资源读取失败 HTTP '+res.status);}
  return res;
}
async function verify(ctx){
  const {revision:actual}=await (await request(ctx,'?fields=revision')).json();
  revision(ctx.input,actual);
}
async function inspect(ctx){
  const {input,doc,signal}=ctx;
  revision(input,doc?.revision);
  await verify(ctx);
  const source=await bridge({project:input.camo_project},signal);
  const result=snapshot(input,doc,source);
  await verify(ctx);
  return result;
}
export async function plan({input,doc,origin,signal}){
  const {summary,binding}=await inspect({input:validateInput(input),doc,origin,signal});
  return {summary,binding};
}

// Match texture-output.mjs: read one native PBR frame per material, reduce complete
// bands with the workbench kernel and extract only the requested shared channels.
async function sharedFrame(ctx,slot,size,targets){
  const {readMaterialBands,bandRows,pbrStride}=await import('../../../workbench/console/public/material-frame.mjs');
  const {reduceMaterial}=await import('../../../workbench/console/public/uv-selection-geometry.mjs');
  const {channelSpecs}=await import('../../../workbench/console/public/paint-channels.mjs');
  const resolution=size===512?512:4096;
  const files=[];
  try{
    for(const [channel,file] of targets){
      files.push({channel,...channelSpecs[channel],fd:openSync(file,'wx')});
    }
    const res=await request(ctx,'/paint/live',{revision:ctx.doc.revision,textureSet:slot,
      tileBase:true,resolution,format:'pbr8'});
    const rgba=Buffer.allocUnsafe(4*size*size*bandRows/resolution);
    await readMaterialBands(res.body,resolution,pbrStride,band=>{
      const pixels=reduceMaterial(band,resolution,size,bandRows);
      for(const {fd,channel,type,offset} of files){
        const rgb=type==='color';
        for(let i=0,p=0;i<pixels.length;i+=pbrStride){
          const j=i+offset;
          rgba[p++]=pixels[j];
          rgba[p++]=pixels[rgb?j+1:j];
          rgba[p++]=pixels[rgb?j+2:j];
          rgba[p++]=channel==='color'?pixels[i+channelSpecs.alpha.offset]:255;
        }
        writeFileSync(fd,rgba);
      }
    });
  }finally{for(const {fd} of files)closeSync(fd);}
}

async function collect(ctx,job,stage,onProgress){
  let totalBytes=0,completed=0;
  const known=new Set();
  async function download(response,entry){
    const digest=createHash('sha256');
    let bytes=0;
    await pipeline(response.body,async function* checked(chunks){
      for await(const chunk of chunks){
        totalBytes+=chunk.length;bytes+=chunk.length;
        if(totalBytes>512*1024**2||bytes>300*1024**2)
          fail('texture_limit','交接包超过 512 MiB 或单张 PNG 超过 300 MiB，请分批导出');
        digest.update(chunk);
        yield chunk;
      }
    },createWriteStream(join(stage,entry.file),{flags:'wx'}),{signal:ctx.signal});
    if(entry.asset&&digest.digest('hex')!==entry.asset)
      fail('texture_hash_mismatch','绑定 PNG 校验失败 '+entry.tile+' '+entry.channel,{},409);
  }
  for(const row of job.manifest.rows){
    const slot=row.source===ctx.doc.source.material?undefined:row.source;
    const entries=job.entries.filter(e=>e.index===row.index);
    const targets=new Map();
    for(const e of entries){
      if(e.color)continue;
      const key=e.asset??row.index+'-'+e.channel;
      e.file=key+(e.asset||row.size===8192?'.png':'.rgba');
      if(e.asset){
        if(!known.has(key)){
          await download(await request(ctx,'/paint/assets/'+e.asset),e);
          known.add(key);
        }
      }else if(row.size===8192){
        if(!known.has(key)){
          await download(await request(ctx,'/paint/texture-export',
            {revision:ctx.doc.revision,textureSet:slot,channel:e.channel}),e);
          known.add(key);
        }
      }else targets.set(e.channel,join(stage,e.file));
    }
    if(targets.size)await sharedFrame(ctx,slot,row.size,targets);
    await verify(ctx);
    completed+=entries.length;
    await onProgress({phase:'snapshot',completed,total:job.entries.length});
  }
}

export async function run({input,doc,origin,signal,output,onProgress=()=>{},binding}){
  const ctx={input:validateInput(input),doc,origin,signal};
  const job=await inspect(ctx);
  if(!isDeepStrictEqual(binding,job.binding))
    fail('plan_changed','输入、贴图、程序或 Camo 工程有变化，请重新计划',{},409);
  if(!isAbsolute(output)||!(await lstat(output)).isDirectory()||(await readdir(output)).length)
    fail('invalid_output','需要宿主分配的空输出目录');
  const stage=await mkdtemp(join(output,'.camo-'));
  try{
    await collect(ctx,job,stage,onProgress);
    await onProgress({phase:'export',completed:0,total:1});
    await verify(ctx);
    const result=await bridge({input:ctx.input,...job},signal,stage);
    await onProgress({phase:'verify',completed:0,total:1});
    await verify(ctx);
    for(const name of ['png','skin','receipt.json'])
      await rename(join(stage,'result',name),join(output,name));
    await onProgress({phase:'verify',completed:1,total:1});
    return result;
  }finally{await rm(stage,{recursive:true,force:true,maxRetries:5});}
}
