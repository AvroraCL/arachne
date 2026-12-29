import {channelSpecs,textureLabel} from './paint-channels.mjs';
import {recipeDialog} from './material-recipe-dialog.mjs';
import {tileMap,tileSize,textureLayout} from './texture-layout.mjs';
import {tilePng,downloadTexture} from './texture-output.mjs';

const storeKey='arachne.textureRecipes.v1';
const sources=new Map([['0',{label:'黑 (0)'}],['1',{label:'白 (1)'}]]);
for(const [key,{type,offset}] of Object.entries(channelSpecs)){
  for(const [i,c] of (type==='color'?['R','G','B']:['']).entries()){
    sources.set(key+(c?'.'+c:''),{key,label:textureLabel(key)+' '+c,component:i,offset:offset+i});
  }
}
const initial={version:1,name:'ORM',pattern:'{set}_{name}.{udim}',mode:1,bands:['ao','roughness','metallic','1']};
const modes=['PNG 快速','PNG 均衡','PNG 高压缩','DDS 无压缩','DDS BC3 / DXT5'];
function safe(text){
  return text.replace(/[^\p{L}\p{N}_. -]/gu,'_').replace(/^[. ]+|[. ]+$/g,'');
}
export function validateRecipe(v){
  if(v?.version!==1||typeof v.name!=='string'||!v.name||v.name.length>48||safe(v.name)!==v.name||
    typeof v.pattern!=='string'||!v.pattern.trim()||v.pattern.length>96||
    /[^\p{L}\p{N}_ .-]/u.test(v.pattern.replace(/\{(set|name|udim|size|project)\}/g,''))||
    !Number.isInteger(v.mode)||!modes[v.mode]||!Array.isArray(v.bands)||v.bands.length!==4||
    !v.bands.every(k=>typeof k==='string'&&sources.has(k.replace(/^!/,''))))throw Error('导出模板名称、占位符或通道无效');
  return {version:1,name:v.name,pattern:v.pattern,mode:v.mode,bands:v.bands};
}
export function recipeName(v,tokens){
  const stem=safe(v.pattern.replace(/\{(set|name|udim|size|project)\}/g,(_,k)=>safe(String(k==='name'?v.name:tokens[k]))));
  if(!stem||new TextEncoder().encode(stem).length>240||/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(stem))
    throw Error('请缩短文件名或更改命名规则');
  return stem+(v.mode<3?'.png':'.dds');
}
export function channelPlan(v,tile,side){
  let lanes=0;
  const overrides=new Map();
  v.bands.forEach((name,index)=>{
    const {key,component,offset}=sources.get(name.replace(/^!/,''));
    const inv=name.startsWith('!')?128:0,shift=index*8;
    if(!key)lanes|=(15|((name.endsWith('1')?128:0)^inv))<<shift;
    else if(side===8192||tileMap(tile,key)){
      lanes|=15<<shift;
      overrides.set(key,(overrides.get(key)??0)|((component+1|inv)<<shift));
    }else lanes|=(offset|inv)<<shift;
  });
  return {lanes,overrides};
}
async function encode(v,doc,set,tile,signal){
  const side=tileSize(textureLayout(doc,set),tile.number);
  const {lanes,overrides}=channelPlan(v,tile,side);
  const maps=[];
  for(const [key,selection] of overrides){
    let blob=await tilePng(doc,set,tile.number,key,signal);
    if(blob.type!=='image/png'){
      const bitmap=await createImageBitmap(blob);
      const canvas=document.createElement('canvas');canvas.width=canvas.height=side;
      try{canvas.getContext('2d').drawImage(bitmap,0,0);blob=await new Promise(r=>canvas.toBlob(r));}
      finally{bitmap.close();canvas.width=1;}
      if(!blob)throw Error('源贴图转码失败');
    }
    maps.push({lanes:selection,blob});
  }
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const worker=new Worker('/texture-recipe-worker.mjs',{type:'module'});
    const stop=()=>{worker.terminate();signal.removeEventListener('abort',abort);};
    const abort=()=>{stop();reject(signal.reason);};
    signal.addEventListener('abort',abort,{once:true});
    worker.onerror=e=>{stop();reject(Error(e.message||'导出编码器未启动'));};
    worker.onmessage=({data})=>{stop();if(data.error)reject(Error(data.error));else resolve(data.file);};
    worker.postMessage({id:doc.id,revision:doc.revision,textureSet:set===doc.source.material?undefined:set,side,lanes,overrides:maps,mode:v.mode});
  });
}
async function deliver(v,doc,set,signal,status){
  const layout=textureLayout(doc,set),tiles=layout.tiles.slice();
  if(!tiles.some(t=>t.number===1001))tiles.unshift({number:1001});
  const names=tiles.map(t=>recipeName(v,{project:doc.name??doc.id,set,size:tileSize(layout,t.number),udim:t.number}));
  if(new Set(names).size!==names.length)throw Error('瓦片文件名重复，请添加 {udim}');
  const files=Object.create(null);let total=0;
  for(const [i,tile] of tiles.entries()){
    status.textContent='正在导出 '+names[i];
    const file=await encode(v,doc,set,tile,signal);signal.throwIfAborted();
    if(tiles.length===1){downloadTexture(file,names[0]);return;}
    if((total+=file.size)>512*1024**2)throw Error('瓦片压缩包超过 512 MiB');
    files[names[i]]=new Uint8Array(await file.arrayBuffer());
  }
  const {zipSync}=await import('three/addons/libs/fflate.module.js');
  const label=Array.from(safe(set)||'Material'),encoder=new TextEncoder();
  while(encoder.encode(label.join('')+'_'+v.name).length>240)label.pop();
  signal.throwIfAborted();downloadTexture(new Blob([zipSync(files,{level:0})],{type:'application/zip'}),label.join('')+'_'+v.name+'.zip');
}

export function recipeExport(doc,set,read){
  const {body,status,show}=recipeDialog('自定义导出模板','导出贴图');
  body.innerHTML=`<label>我的模板<select data-presets></select></label>
    <label>模板名称<input data-name maxlength="48" required></label><label>文件名<input data-pattern maxlength="96" required></label>
    <small>{project} 工程　{set} 纹理集　{name} 模板　{udim} 瓦片　{size} 尺寸</small>
    <label>格式与压缩<select data-mode></select></label>
    <div data-actions><button type="button">保存模板</button> <button type="button">导入</button> <button type="button">分享 JSON</button>
    <input type="file" hidden accept=".json"></div>`;
  const find=k=>body.querySelector('[data-'+k+']');
  const actions=find('actions'),presets=find('presets'),name=find('name'),pattern=find('pattern'),mode=find('mode');
  modes.forEach((title,i)=>mode.add(new Option(title,i)));
  const bands=Array.from('RGBA',c=>{
    const label=document.createElement('label');
    label.innerHTML=c+' 通道<span><select aria-label="'+c+' 通道"></select> <input type="checkbox" aria-label="反转 '+c+'"> 反转</span>';
    const select=label.querySelector('select'),invert=label.querySelector('input');
    for(const [key,item] of sources)select.add(new Option(item.label,key));
    body.insertBefore(label,actions);
    return {set(k){invert.checked=k.startsWith('!');select.value=k.replace(/^!/,'');},get(){return (invert.checked?'!':'')+select.value;}};
  });
  const value=()=>validateRecipe({version:1,name:name.value.trim(),pattern:pattern.value.trim(),mode:+mode.value,bands:bands.map(b=>b.get())});
  const load=v=>{name.value=v.name;mode.value=v.mode;pattern.value=v.pattern;bands.forEach((b,i)=>b.set(v.bands[i]));};
  let list=[];
  try{list=JSON.parse(localStorage.getItem(storeKey)||'[]').map(validateRecipe);}catch{status.textContent='无法读取本机模板';}
  function refresh(){presets.replaceChildren(new Option('默认 ORM','-1'),...list.map((v,i)=>new Option(v.name,i)));}
  presets.onchange=()=>load(list[presets.value]??initial);
  refresh();load(initial);
  const [save,pick,share]=actions.querySelectorAll('button'),file=actions.querySelector('input');
  save.onclick=()=>{
    try{
      const v=value(),next=[v,...list.filter(p=>p.name!==v.name)];
      localStorage.setItem(storeKey,JSON.stringify(next));list=next;refresh();presets.value='0';status.textContent='已保存到本机';
    }catch(e){status.textContent=e.message;}
  };
  pick.onclick=()=>file.click();
  file.onchange=async()=>{
    try{
      const source=file.files[0];if(!source)return;
      if(source.size>16384)throw Error('模板文件过大');
      load(validateRecipe(JSON.parse(await source.text())));presets.selectedIndex=-1;status.textContent='已载入，可保存到本机';
    }catch(e){status.textContent=e.message;}finally{file.value='';}
  };
  share.onclick=()=>{
    try{const v=value();downloadTexture(new Blob([JSON.stringify(v,null,2)],{type:'application/json'}),v.name+'.json');}
    catch(e){status.textContent=e.message;}
  };
  show(async signal=>{
    if(read()?.id!==doc.id||read().revision!==doc.revision)throw Error('工程已更新，请重新打开模板');
    const v=value(),controls=body.querySelectorAll('input,button,select');
    controls.forEach(c=>c.disabled=true);
    try{await deliver(v,doc,set,signal,status);}
    finally{controls.forEach(c=>c.disabled=false);}
  });
}
