// SPDX-License-Identifier: GPL-3.0-only
// Based on HAREKAZE-467/Chromove's War Thunder export workflow.
import {buildSkinPlan,templateConflicts} from './chromove-wt-plan.mjs';
import {field,element,panel} from './surface-addon.mjs';
import {downloadTexture} from './texture-output.mjs';
import {textureLayout} from './texture-layout.mjs';
import {activeExtension} from './extension-center.mjs';
import {protectionPlan} from './wt-protection-settings.mjs';

function protection(doc,plan,wtSource){
  const rules=protectionPlan(doc,plan.groups,activeExtension('wt-protect'));
  if(rules.length&&!wtSource)throw Error('保护原图时请选择「战雷原图」法线约定');
  return rules;
}
function checkProtection(doc,plan,rules){
  if(JSON.stringify(rules)!==JSON.stringify(protection(doc,plan,true)))throw Error('保护规则已变化，请重新导出');
}

function encode(request,signal,status){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const worker=new Worker('/chromove-skin-worker.mjs',{type:'module'});
    const abort=()=>{worker.terminate();reject(signal.reason);};
    signal.addEventListener('abort',abort,{once:true});
    function stop(){worker.terminate();signal.removeEventListener('abort',abort);}
    worker.onerror=e=>{stop();reject(Error(e.message||'DDS 编码器无法启动'));};
    worker.onmessage=({data})=>{
      if(data.status){status.textContent=data.status;return;}
      stop();if(data.error)reject(Error(data.error));else resolve(data.file);
    };
    worker.postMessage(request);
  });
}
export async function exportSourceSkin(context,ref,size,status,doc){
  const {id,revision,slot,signal}=context;
  const plan=buildSkinPlan([{slot,name:ref.colorFrom,colorFrom:ref.colorFrom,
    material:ref.normalLoaded,normalFrom:ref.normalFrom}]);
  const protections=protection(doc,plan,true);
  const file=await encode({id,revision,plan,size,protections,flip:false,wtSource:true,bc3:false,alpha:0},signal,status);
  await context.verify();
  checkProtection(doc,plan,protections);
  context.download(file,plan.name+'.zip');
  status.textContent=plan.files.length+' 张 DDS 和 BLK 已校验'+(protections.length?' · 已保护 '+protections[0].name:'');
}
export function open(ctx){
  const ui=panel(ctx),{doc,slot,body,signal,status}=ui;
  ui.style('/chromove-skin.css');
  const sources=ctx.sources??new Map();
  const preferred=textureLayout(doc,slot).size;
  const settings=element(body,'div','','wt-settings');
  const bundle=field(settings,'包名','');
  bundle.placeholder='默认使用首张贴图名称';
  const size=field(settings,'输出尺寸',String([512,1024,2048,4096].find(n=>preferred<=n)??4096),['512','1024','2048','4096']);
  const format=field(settings,'DDS 格式','无损 32 位',['无损 32 位','DXT5']);
  const alpha=field(settings,'颜色 Alpha','工程透明度',['工程透明度','纯黑','纯白']);
  const mode=field(settings,'法线约定',sources.size?'战雷原图':'Chromove',['战雷原图','Chromove']);
  const flip=field(settings,'额外翻转法线 Y',false,'checkbox');
  const toolbar=element(body,'div','','wt-toolbar');
  const count=element(toolbar,'strong');
  const rows=[];
  function button(title,run){
    const b=element(toolbar,'button',title);
    b.type='button';b.onclick=()=>{run();describe();};
  }
  button('全选',()=>rows.forEach(r=>r.included.checked=true));
  button('仅当前',()=>rows.forEach(r=>r.included.checked=r.name===slot));
  button('批量固定颜色',()=>{
    const on=rows.some(r=>r.included.checked&&!r.fixed.checked);
    for(const r of rows)if(r.included.checked)r.fixed.checked=on;
  });
  const aliasList=s=>s.split(/[,，\s]+/).filter(Boolean);
  const slots=new Set([slot,doc.source.material,...Object.keys(doc.paint.textureSets??{})]);
  // The live tile-base route can read unedited embedded maps without
  // creating a paint layer or changing the project revision.
  for(const [name,ref] of sources)if(ref.colorLoaded)slots.add(name);
  for(const name of slots){
    const ref=sources.get(name);
    const section=element(body,'section','','wt-slot');
    const head=element(section,'div','','wt-head');
    const included=field(head,'导出 '+name,name===slot,'checkbox');
    included.parentElement.firstChild.remove();
    const title=element(head,'button',name);
    title.type='button';title.title=name;
    element(head,'small',!ref?'手动映射':!ref.colorLoaded?'未加载原色图':
      ref.normalLoaded?'已关联颜色和 N 图':'仅关联颜色');
    const grid=element(section,'div','','wt-fields');
    function expand(on){
      title.setAttribute('aria-expanded',String(on));grid.hidden=!on;
    }
    expand(name===slot);
    title.onclick=()=>expand(grid.hidden);
    included.onchange=()=>{if(included.checked)expand(true);};
    const stem=field(grid,'游戏贴图名称',ref?.colorFrom||name.replace(/[^a-zA-Z0-9_-]/g,'_'));
    const damage=field(grid,'损伤贴图',/_c_dmg$/i.test(stem.value),'checkbox');
    const colorFrom=field(grid,'颜色源名',ref?.colorFrom??'');
    const fixed=field(grid,'固定颜色 set_tex',false,'checkbox');
    const normalFrom=field(grid,'材质源名',ref?.normalFrom??'');
    const material=field(grid,'包含材质 _n',ref?ref.normalLoaded:true,'checkbox');
    for(const input of [colorFrom,normalFrom])input.placeholder=ref?'请核对源名':'跟随贴图名称';
    const more=element(grid,'details','','wt-alias');
    element(more,'summary','一图多映射');
    const colorAliases=field(more,'额外颜色源名',''),normalAliases=field(more,'额外材质源名','');
    for(const input of [colorAliases,normalAliases])input.placeholder='多个原名用空格或逗号分隔';
    rows.push({name,included,fixed,read(){
      section.classList.toggle('included',included.checked);
      normalFrom.disabled=normalAliases.disabled=!material.checked;
      if(!included.checked)return [];
      if(textureLayout(doc,name).tiles.length)throw Error(name+' 含独立 UDIM 瓦片，请先合成单张贴图');
      if(ref&&!colorFrom.value.trim())throw Error(name+' 缺少颜色源名，请核对后填写');
      if(ref&&material.checked&&!normalFrom.value.trim())throw Error(name+' 缺少材质源名，请核对后填写');
      return [{slot:name,name:stem.value,material:material.checked,damage:damage.checked,
        fixed:fixed.checked,colorFrom:colorFrom.value,normalFrom:normalFrom.value,
        autoSources:ref,
        colorAliases:aliasList(colorAliases.value),normalAliases:aliasList(normalAliases.value)}];
    }});
  }
  const advanced=element(body,'details','','wt-template');
  element(advanced,'summary','BLK 模板与补充 DDS');
  const template=element(advanced,'textarea');
  template.placeholder='粘贴 BLK，留空自动生成。匹配的模板指令优先。';
  template.setAttribute('aria-label','BLK 模板');
  const conflicts=element(advanced,'div');
  const choices=new Map();
  const extras=field(advanced,'补充 DDS','','file');
  extras.accept='.dds';extras.multiple=true;
  const omit=field(advanced,'排除模板中未匹配的映射',false,'checkbox');
  function plan(){
    return buildSkinPlan(rows.flatMap(r=>r.read()),{bundle:bundle.value,template:template.value,
      omit:omit.checked,choices,extras:[...extras.files]});
  }
  function describe(event){
    count.textContent='纹理集  '+rows.filter(r=>r.included.checked).length+' / '+rows.length;
    try{
      if(event?.target===template){
        choices.clear();conflicts.replaceChildren();
        if(template.value.trim())for(const [key,options] of templateConflicts(template.value)){
          const select=field(conflicts,key,'请选择',['请选择',...options.map(o=>o.type+' → '+o.to+(o.param?' · '+o.param:''))]);
          select.oninput=()=>choices.set(key,select.selectedIndex-1);
        }
      }
      const p=plan();
      const protectedSlots=protection(doc,p,mode.selectedIndex===0).map(r=>'原图保护 · '+r.slot+' · '+r.name);
      if(protectedSlots.length&&format.selectedIndex===1)protectedSlots.push('DXT5 为有损压缩，精确保留请使用无损 32 位');
      status.textContent=[...protectedSlots,...p.warnings,...p.maps.map(m=>m.from+' → '+m.to+'  ·  '+m.type),p.name+'.blk'].join('\n');
      status.classList.remove('wt-error');
      submit.disabled=false;
    }catch(e){status.textContent=e.message;status.classList.add('wt-error');submit.disabled=true;}
  }
  ui.action('复制 BLK',async()=>{
    await navigator.clipboard.writeText(plan().blk);
    status.textContent='已复制 BLK';
  });
  const submit=ui.action('导出并校验',async()=>{
    const p=plan();
    const protections=protection(doc,p,mode.selectedIndex===0);
    const file=await encode({id:doc.id,revision:doc.revision,plan:p,size:Number(size.value),protections,flip:flip.checked,
      wtSource:mode.selectedIndex===0,bc3:format.selectedIndex===1,alpha:alpha.selectedIndex},signal,status);
    await ui.verify();
    checkProtection(doc,p,protections);
    downloadTexture(file,p.name+'.zip');
    status.textContent=p.files.length+' 张 DDS 已校验，BLK 引用和压缩包完整'+
      (protections.length?' · 已保护 '+protections.length+' 个纹理集':'');
  },true);
  body.oninput=describe;describe();
}
