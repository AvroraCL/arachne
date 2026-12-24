// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
// Only the flat user-skin dialect is accepted. No includes, directories or
// executable directives. Template text is parsed as data and never copied raw.
import {textureLayout} from './texture-layout.mjs';
import {protectionPlan,validateProtections} from './wt-protection-settings.mjs';

const lower=s=>s.toLowerCase();
const invalid=msg=>{throw Error(msg);};
const identifier=(s,what)=>{
  if(!/^[a-z0-9_][a-z0-9_.-]{0,125}$/i.test(s)||s.includes('..')||s.endsWith('.')||
    /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s))
    invalid(what+'无效，请用英文字母、数字、下划线或短横线');
  return s;
};
function source(s){
  const id=s.replace(/\*$/,'');
  identifier(id,'游戏源名');
  return lower(id);
}
function destination(s){
  if(!/^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,125}\.(?:dds|tga)$/iu.test(s)||s.includes('..'))
    invalid('模板目标必须是无路径的 DDS 或 TGA 文件名');
  return s.replace(/\.(dds|tga)$/i,'.dds');
}
export function parseBLK(text,warnings=[]){
  if(text.length>1048576)invalid('BLK 超过 1 MiB');
  text=text.replace(/^([ \t]*to\s*:\s*t\s*=\s*"[\p{L}\p{N}_.-]+\.(?:dds|tga))[ \t]*\r?$/gimu,(_,line)=>{
    warnings.push('已补齐目标文件名的引号');return line+'"';
  });
  const tokens=/\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[{}:;=]|"([^"\r\n]*)"|'([^'\r\n]*)'|[\p{L}\p{N}_*.-]+/uy;
  const parts=[];
  for(let i=0;i<text.length;){
    tokens.lastIndex=i;
    const m=tokens.exec(text);
    if(!m)invalid('无法读取 BLK 第 '+text.slice(0,i).split('\n').length+' 行');
    i=tokens.lastIndex;
    if(!/^(?:\s|\/|;)/.test(m[0]))parts.push(m[1]??m[2]??m[0]);
  }
  let i=0,header=false;
  function take(token){
    const value=parts[i++];
    if(!value||token&&value!==token)invalid('BLK 结构错误，请核对 '+(token||'字段值'));
    return value;
  }
  const value=()=>{take(':');take('t');take('=');return take();};
  const entries=[];
  while(i<parts.length){
    const type=take();
    if(type==='name'){
      if(header)invalid('重复的 BLK 名称');
      if(value()!=='user')warnings.push('名称将统一为 user');
      header=true;continue;
    }
    if(!['set_tex','replace_tex'].includes(type))invalid('不支持的 BLK 指令 '+type);
    take('{');
    const fields={};
    while(parts[i]!=='}'){
      const key=take();
      if(!['param','from','to'].includes(key)||Object.hasOwn(fields,key))invalid('未知或重复的映射字段 '+key);
      fields[key]=value();
    }
    take('}');
    if(!fields.from||!fields.to)invalid('BLK 映射缺少 from 或 to');
    source(fields.from);
    destination(fields.to);
    if(fields.param)identifier(fields.param,'param');
    entries.push({type,...fields});
  }
  if(!entries.length)invalid('没有可导入的贴图映射');
  return entries;
}
export function printBLK(maps){
  const blocks=maps.map(({type,from,to,param})=>{
    const extra=param?'\n  param:t="'+param+'"':'';
    return type+'{\n  from:t="'+from+'"\n  to:t="'+to+'"'+extra+'\n}';
  });
  return 'name:t="user"\n\n'+blocks.join('\n\n')+'\n';
}

function groupEntries(entries){
  const result=new Map();
  for(const e of entries){
    const id=source(e.from);
    if(!result.has(id))result.set(id,[]);
    result.get(id).push(e);
  }
  return result;
}
function compatible(items){
  return new Set(items.map(e=>destination(e.to))).size===1;
}
function uniqueEntries(items){
  return items.filter((e,i)=>items.findIndex(x=>x.type===e.type&&x.from===e.from&&x.param===e.param&&x.to===e.to)===i);
}
export function templateConflicts(text){
  const conflicts=new Map();
  for(const [id,items] of groupEntries(parseBLK(text))){
    const options=uniqueEntries(items);
    if(!compatible(options))conflicts.set(id,options);
  }
  return conflicts;
}

export function buildSkinPlan(sets,{template='',bundle='',extras=[],omit=false,choices=new Map()}={}){
  if(!sets.length)invalid('请至少选择一个贴图组');
  const known=new Map(),occupied=new Map(),files=[],maps=[],supplements=[],groups=[];
  const warnings=[],entries=[],retained=new Set();
  const parsed=template.trim()?parseBLK(template,warnings):[];
  for(const [k,items] of groupEntries(parsed)){
    const unique=uniqueEntries(items);
    const keep=compatible(unique),selected=keep?unique[0]:unique[choices.get(k)];
    if(!selected)invalid('同一源名有不同映射，请先选择 '+items[0].from+' 的目标');
    if(unique.length!==items.length)warnings.push('已合并重复项 '+selected.from);
    if(!keep)warnings.push('已选择 '+selected.from+' → '+selected.to);
    if(keep&&unique.length>1)warnings.push(selected.from+' 保留多条同目标指令，请在游戏中复核');
    known.set(k,selected);
    for(const e of keep?unique:[selected])retained.add(e);
  }
  for(const e of parsed)if(retained.has(e))entries.push(e);
  function reserve(to,owner){
    identifier(to.replace(/\.dds$/i,''),'DDS 文件名');
    const k=lower(to);
    if(occupied.has(k))invalid('文件重名 '+to+'，请检查 '+occupied.get(k)+' 和 '+owner);
    occupied.set(k,owner);files.push(to);
  }
  const used=new Set(),aliases=new Map();
  for(const set of sets){
    const raw=set.name.trim().replace(/\.dds$/i,'');
    if(/\.(tga|png|jpg|jpeg|webp)$/i.test(raw))invalid("请输入不含扩展名的游戏贴图名称");
    const damage=!!set.damage||/_c_dmg$/i.test(raw);
    const stem=identifier(raw.replace(/_c(?:_dmg)?$/i,''),(set.slot||'当前贴图组')+' 的贴图名称');
    const group={slot:set.slot,files:[],stem};
    for(const channel of set.material?['c','n']:['c']){
      const id=stem+'_'+channel+(damage?'_dmg':'');
      const custom=(channel==='c'?set.colorFrom:set.normalFrom)?.trim();
      const key=source(custom||id);
      if(used.has(key))invalid('游戏源名重复 '+key);
      const e=known.get(key);
      const original=channel==='c'?set.autoSources?.colorFrom:set.autoSources?.normalFrom;
      if(parsed.length&&!e&&custom&&custom!==original)invalid('模板中找不到源名 '+custom);
      const useSet=channel==='c'&&set.fixed;
      const from=e?.from||((custom||id).replace(/\*$/,'')+'*');
      const type=e?.type||(useSet?'set_tex':'replace_tex');
      const param=e?.param||(type==='set_tex'&&useSet?'camo_skin_tex':undefined);
      const target=e&&destination(e.to);
      const to=target&&/^[\x00-\x7F]+$/.test(target)?target:id+'.dds';
      reserve(to,set.slot||id);used.add(key);
      if(target)aliases.set(lower(target),to);
      maps.push({from,to,type,param});group.files.push(to);
      for(const alias of (channel==='c'?set.colorAliases:set.normalAliases)??[]){
        const k=source(alias);
        if(used.has(k)||known.has(k))invalid('额外源名重复或已在模板中映射 '+alias);
        used.add(k);
        maps.push({from:alias.replace(/\*$/,'')+'*',to,type,param});
      }
    }
    groups.push(group);
  }
  const external=new Map();
  for(const file of extras){
    if(!/\.dds$/i.test(file.name))invalid('补充文件只接受 DDS');
    if(external.has(lower(file.name)))invalid('补充文件重名 '+file.name);
    external.set(lower(file.name),file);
  }
  const missing=[];
  for(const e of entries){
    if(used.has(source(e.from)))continue;
    const target=destination(e.to),key=lower(target);
    let to=aliases.get(key);
    if(!to){
      const file=external.get(key);
      if(!file){if(!omit)missing.push(target);else warnings.push('已排除 '+e.from);continue;}
      if(file.size===0)invalid(file.name+' 是空文件，请换用完整 DDS');
      to=/^[\x00-\x7f]+$/.test(target)?target:e.from.replace(/\*$/,'')+'.dds';
      reserve(to,'模板补充文件');
      aliases.set(key,to);supplements.push({to,file});
    }
    maps.push({...e,to});
  }
  if(missing.length)invalid('模板还缺 '+missing.length+' 项，请补充 DDS 或排除未匹配项。'+missing.slice(0,4).join('、'));
  const name=identifier(bundle.trim().replace(/\.(?:blk|zip)$/i,'')||groups[0].stem,'包名');
  // Keep source precedence from the template. New entries follow it in slot order.
  const resolved=new Map(maps.map(m=>[source(m.from),m]));
  const generated=maps.filter(m=>!known.has(source(m.from)));
  maps.length=0;
  for(const e of entries){
    const match=resolved.get(source(e.from));
    if(match)maps.push({...e,to:match.to,param:e.param??(known.get(source(e.from))===e?match.param:undefined)});
  }
  maps.push(...generated);
  const blk=printBLK(maps);
  return {name,files,groups,blk,supplements,maps,warnings};
}

// Existing assets are carried through without re-encoding. Reject truncated
// mip chains, arrays and volume textures before including the original bytes.
export function checkSupplement(bytes,fileSize=bytes.length){
  const bad=()=>{throw Error('需要有效的二维 DDS 或完整的 Mip 数据');};
  if(bytes.length<128)bad();
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const get=i=>view.getUint32(i,true);
  let w=get(16),h=get(12),size=128,stride=0,block=0;
  const mips=get(28)||1;
  if(get(0)!==0x20534444||get(4)!==124||get(76)!==32||get(112)||get(24)>1||
    !w||!h||Math.max(w,h)>16384||mips>Math.floor(Math.log2(Math.max(w,h)))+1)bad();
  if(get(80)&4){
    const kind=String.fromCharCode(...bytes.subarray(84,88));
    if(['DXT1','ATI1','BC4U','BC4S'].includes(kind))block=8;
    else if(['DXT2','DXT3','DXT4','DXT5','ATI2','BC5U','BC5S'].includes(kind))block=16;
    else if(kind==='DX10'){
      if(bytes.length<148||get(132)!==3||get(136)&4||get(140)!==1)bad();
      size=148;
      const f=get(128);
      if(f>=70&&f<=72||f>=79&&f<=81)block=8;
      else if(f>=73&&f<=78||f>=82&&f<=84||f>=94&&f<=99)block=16;
      else if([28,29,87,88,91,93].includes(f))stride=4;
    }
  }else if((get(80)&0x40)&&[16,24,32].includes(get(88)))stride=get(88)/8;
  if(!stride&&!block)throw Error('暂不支持此 DDS 像素格式');
  for(let i=0;i<mips;i++){
    size+=block?Math.ceil(w/4)*Math.ceil(h/4)*block:w*h*stride;
    w=Math.max(1,w>>1);h=Math.max(1,h>>1);
  }
  if(fileSize<size)bad();
}

function fields(value,allowed){
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('涂装预设需要对象');
  for(const key of Object.keys(value))if(!allowed.includes(key))throw Error('未知的涂装设置 '+key);
}
export function readSkin(doc,skin,enabled){
  fields(skin,['sets','size','flip','wtSource','alpha','bc3','bundle','template','protections','padding','fleet']);
  const {sets,size,flip,wtSource,alpha,bc3,bundle,template}=skin;
  const {padding=size==='source'}=skin;
  if(typeof padding!=='boolean')throw Error('UV 边缘膨胀开关无效');
  if(!['source',512,1024,2048,4096].includes(size)||![0,1,2].includes(alpha)||
     ![flip,wtSource,bc3].every(v=>typeof v==='boolean')||!Array.isArray(sets))
    throw Error('请核对 DDS 尺寸、法线、透明度与压缩选项');
  const slots=new Set();
  for(const set of sets){
    fields(set,['name','slot','material','damage','fixed','colorFrom','normalFrom']);
    if(!set.slot||typeof set.slot!=='string'||slots.has(set.slot)||typeof set.material!=='boolean'||
      ![set.damage,set.fixed].every(v=>v===undefined||typeof v==='boolean'))throw Error('纹理集设置错误或重复');
    slots.add(set.slot);
    if(textureLayout(doc,set.slot).tiles.length)throw Error(set.slot+' 含独立 UDIM 瓦片，请先合成单张贴图');
  }
  const plan=buildSkinPlan(sets,{bundle,template});
  if(skin.fleet!==undefined)applyFleet(doc,plan,skin.fleet);
  const saved=validateProtections(skin.protections);
  const protections=protectionPlan(doc,plan.groups,enabled,saved);
  if(protections.length!==saved.length)throw Error('保护规则包含未导出的材质');
  if(protections.length&&!wtSource)throw Error('保护原图时请选择「战雷原图」法线约定');
  if(protections.length&&bc3)plan.warnings.push('DXT5 为有损压缩，精确保留请使用无损 32 位');
  return {id:doc.id,revision:doc.revision,plan,size,flip,wtSource,alpha,bc3,protections,padding};
}

const isHash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function vehicleId(id){
  if(typeof id!=='string'||/\.(blk|zip)$/i.test(id))invalid('请填写完整载具 ID');
  return identifier(id,'载具 ID');
}

// Variant BLKs are complete, ordered references, never partial patches.
export function vehicleMaps(text){
  const entries=[],seen=new Set(),targets=new Map(),warnings=[];
  for(const e of parseBLK(text,warnings)){
    const name=destination(e.to);
    identifier(name.slice(0,-4),'DDS 文件名');
    const key=JSON.stringify([source(e.from),e.type,e.param]);
    if(targets.has(key)&&targets.get(key)!==name)invalid(e.from+' 同一指令引用不同文件');
    targets.set(key,name);
    const exact=JSON.stringify([e.from,e.type,e.param,name]);
    if(!seen.has(exact))entries.push({...e,to:name});
    seen.add(exact);
  }
  for(const [key,items] of groupEntries(entries))if(items.length>1)
    warnings.push(key+' 有多条指令，请在游戏中核实');
  return {entries,warnings};
}
function applyFleet(doc,plan,fleet){
  fields(fleet,['vehicles','assets','confirmed','model']);
  const {vehicles,assets}=fleet;
  if(!Array.isArray(vehicles)||!vehicles.length||vehicles.length>24||!Array.isArray(assets)||assets.length>128)
    invalid('需要 1–24 辆适配车型，最多 128 张专用贴图');
  const ids=new Set([lower(vehicleId(plan.name))]),files=new Set(plan.files.map(lower)),refs=new Set();
  const model=value=>{if(value!==undefined&&!isHash(value))invalid('参考模型指纹无效');return value;};
  plan.model=model(fleet.model);
  plan.confirmed=fleet.confirmed===true;
  if(!plan.confirmed)plan.warnings.push('主车 ID 和映射待确认，仅供试导');
  plan.vehicles=vehicles.map(v=>{
    fields(v,['id','template','confirmed','model']);
    const id=vehicleId(v.id);
    if(ids.has(lower(id)))invalid('载具 ID 重复 '+id);
    ids.add(lower(id));
    try{
      const {entries,warnings}=vehicleMaps(v.template);
      for(const m of entries)refs.add(m.to);
      if(v.confirmed!==true)warnings.push('载具 ID 和映射待确认，仅供试导');
      plan.warnings.push(...warnings.map(w=>id+' · '+w));
      return {id,blk:printBLK(entries),maps:entries,files:[...new Set(entries.map(m=>m.to))],model:model(v.model),confirmed:v.confirmed===true};
    }catch(e){invalid(id+' · '+e.message);}
  });
  plan.assets=assets.map(a=>{
    fields(a,['file','sha256','documentId','imageSha256','keepAlpha']);
    if(typeof a.file!=='string'||!a.file.endsWith('.dds')||!refs.has(a.file))invalid('专用贴图未引用 '+a.file);
    if(files.has(lower(a.file)))invalid('专用贴图重名 '+a.file);
    if(!isHash(a.sha256))invalid('缺少原件指纹 '+a.file);
    files.add(lower(a.file));plan.files.push(a.file);
    if(a.documentId!==undefined){
      const docs=doc.paint?.imageDocuments;
      if(typeof a.documentId!=='string'||!docs||!Object.hasOwn(docs,a.documentId)||(a.imageSha256!==undefined&&!isHash(a.imageSha256)))
        invalid(a.file+' 的图像文档或绑定指纹无效');
      const {width,height}=docs[a.documentId];
      if(![width,height].every(n=>Number.isInteger(n)&&n>0&&n<=4096&&!(n&(n-1))))invalid(a.file+' 图像尺寸须为 2 的幂且不超过 4K');
      if(a.keepAlpha!==undefined&&typeof a.keepAlpha!=='boolean')invalid('颜色 Alpha 选项无效');
      if(/_n(_dmg)?\.dds$/i.test(a.file)&&a.keepAlpha)invalid('N 图 Alpha 是法线数据，请使用完整通道');
      return {...a,width,height};
    }
    if(a.imageSha256!==undefined||a.keepAlpha!==undefined)invalid('请先关联图像文档');
    return a;
  });
  for(const vehicle of plan.vehicles)for(const name of vehicle.files)
    if(!plan.files.includes(name))invalid(vehicle.id+' 缺少 '+name);
  plan.installReady=plan.confirmed&&plan.vehicles.every(v=>v.confirmed);
}

// Both archive writers must reject missing or orphaned textures.
export function verifyReferences({blk,files,vehicles=[]}){
  const refs=new Set([blk,...vehicles.map(v=>v.blk)].flatMap(text=>parseBLK(text).map(entry=>entry.to)));
  if(refs.size!==files.length||new Set(files).size!==files.length||
      files.some(name=>!refs.has(name)||!name.endsWith('.dds')))
    throw Error('贴图文件与 BLK 引用不一致');
}
