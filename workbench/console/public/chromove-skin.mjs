// SPDX-License-Identifier: GPL-3.0-only
// Based on HAREKAZE-467/Chromove's War Thunder export workflow.
import {buildSkinPlan,templateConflicts} from './chromove-wt-plan.mjs';
import {field,element,panel} from './surface-addon.mjs';
import {downloadTexture} from './texture-output.mjs';
import {textureLayout} from './texture-layout.mjs';
import {activeExtension} from './extension-center.mjs';
import {savedProtections,protectionPlan,validateProtections} from './wt-protection-settings.mjs';

// Leave transparent padding for the filter. A square decal spanning
// (size - 1) / side maps its endpoint samples to the original texel centers.
function repairImage({side,pixels}){
  let l=side,t=side,r=0,b=0;
  for(const [i] of pixels){
    const x=i%side,y=Math.floor(i/side);
    l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);
  }
  const size=Math.min(side,Math.max(Math.ceil(.01*side)+1,r-l+5,b-t+5));
  const offset=(start,end)=>Math.max(0,Math.min(side-size,Math.floor((start+end+1-size)/2)));
  const left=offset(l,r),top=offset(t,b);
  const layer=document.createElement('canvas');
  layer.width=layer.height=size;
  const g=layer.getContext('2d'),image=g.createImageData(size,size);
  for(const [i,rgb] of pixels){
    const j=(Math.floor(i/side)-top)*size+i%side-left;
    image.data.set([...rgb,255],4*j);
  }
  g.putImageData(image,0,0);
  return {layer,placement:{x:(left+size/2)/side,y:(top+size/2)/side,scale:(size-1)/side}};
}

function protection(doc,plan,wtSource){
  const rules=protectionPlan(doc,plan.groups,activeExtension('wt-protect'));
  if(rules.length&&!wtSource)throw Error('保护原图时请选择「战雷原图」法线约定');
  return rules;
}
function checkProtection(doc,plan,rules){
  if(JSON.stringify(rules)!==JSON.stringify(protection(doc,plan,true)))throw Error('保护规则已变化，请重新导出');
}

function encode(request,signal,status,checks=[]){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const worker=new Worker('/chromove-skin-worker.mjs',{type:'module'});
    const abort=()=>{worker.terminate();reject(signal.reason);};
    signal.addEventListener('abort',abort,{once:true});
    function stop(){worker.terminate();signal.removeEventListener('abort',abort);}
    worker.onerror=e=>{stop();reject(Error(e.message||'DDS 编码器无法启动'));};
    worker.onmessage=({data})=>{
      if(data.inspection){checks.push(data.inspection);return;}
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
// CLI and the panel both use the production BLK planner and the same Rust/WASM worker.
function fields(value,allowed){
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('涂装预设需要对象');
  for(const key of Object.keys(value))if(!allowed.includes(key))throw Error('未知的涂装设置 '+key);
}
function readSkin(doc,skin,enabled){
  fields(skin,['sets','size','flip','wtSource','alpha','bc3','bundle','template','protections']);
  const {sets,size,flip,wtSource,alpha,bc3,bundle,template}=skin;
  if(![512,1024,2048,4096].includes(size)||![0,1,2].includes(alpha)||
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
  const saved=validateProtections(skin.protections);
  const protections=protectionPlan(doc,plan.groups,enabled,saved);
  if(protections.length!==saved.length)throw Error('保护规则包含未导出的材质');
  if(protections.length&&!wtSource)throw Error('保护原图时请选择「战雷原图」法线约定');
  if(protections.length&&bc3)plan.warnings.push('DXT5 为有损压缩，精确保留请使用无损 32 位');
  return {id:doc.id,revision:doc.revision,plan,size,flip,wtSource,alpha,bc3,protections};
}

export async function deliverSkin({project,revision,skin,output},enabled){
  const root='/api/projects/'+encodeURIComponent(project);
  async function read(path){
    const res=await fetch(root+path,{cache:'no-store'});
    if(!res.ok)throw Error('无法读取工程纹理集');
    const data=await res.json();
    if(data.revision!==revision)throw Error('工程修订已变化');
    return data;
  }
  const request=readSkin(await read(''),skin,enabled);
  const {plan,size,protections}=request;
  const {textureSets}=await read('/paint/texture-sets');
  for(const {slot} of plan.groups){
    if(!textureSets.some(s=>s.name===slot&&s.paintable))throw Error('找不到可绘制的材质 '+slot);
  }
  const mipChecks=[];
  const file=await encode({...request,checkOnly:!output},new AbortController().signal,{},mipChecks);
  if(output)downloadTexture(file,'skin.zip');
  return {dds:plan.files.length,warnings:plan.warnings,skin:{bundle:plan.name,size,mipChecks,files:plan.files,
    mappings:plan.maps,protectedSlots:protections.map(r=>r.slot),normal:skin.wtSource?'wt':'chromove',
    flip:skin.flip,alpha:skin.alpha,bc3:skin.bc3,archiveVerified:!!output}};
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
  async function requestDelivery(options){
    await ui.verify();
    const res=await fetch('/api/projects/'+doc.id+'/delivery',{method:'POST',signal,
      headers:{'Content-Type':'application/json','X-Arachne-Panel':'wt-skin'},
      body:JSON.stringify({revision:doc.revision,...options})});
    if(!res.ok)throw Error((await res.json()).error||'工程检查失败');
    const result=await res.blob();
    await ui.verify();
    return result;
  }
  const scan=element(toolbar,'button','检查全模型');
  scan.type='button';
  scan.title='扫描全部材质的 UV 接缝，识别贴图编号，无需预设';
  scan.onclick=()=>ui.run(async()=>{
    status.classList.remove('wt-error');
    status.textContent='正在检查全模型的 UV 接缝和编号区域…';
    const bundle=await requestDelivery({scan:true});
    const {unzipSync}=await import('three/addons/libs/fflate.module.js');
    const data=unzipSync(new Uint8Array(await bundle.arrayBuffer()),{
      filter:entry=>['report.json','inspection.png'].includes(entry.name)
    });
    const {inspection:info}=JSON.parse(new TextDecoder().decode(data['report.json']));
    const bitmap=await createImageBitmap(new Blob([data['inspection.png']],{type:'image/png'}));
    if(signal.aborted){bitmap.close();return;}
    const percent=info.seamEdges?100*info.sampled/info.seamEdges:0;
    const coverage=!info.seamEdges?'无接缝':info.sampled===info.seamEdges?'100%':
      percent>=99.995?'>99.99%':percent.toFixed(percent>99?2:1)+'%';
    const summary='比色覆盖 '+coverage+'，'+info.review+' 段待复核，'+(info.filteredRisk??0)+' 段过滤风险，'+info.editable+' 处可编辑文字，贴图识别 '+
      (info.recognized??0)+' / '+info.candidates+' 处'+(info.partial?'，另有 '+info.partial+' 处缺字':'');
    status.textContent=summary;
    const dialog=element(ui.box,'dialog','','extension-dialog wt-inspection');
    dialog.setAttribute('aria-label','全模型检查');
    const header=element(dialog,'header','全模型检查');
    const close=element(header,'button','×');
    close.setAttribute('aria-label','关闭检查');
    close.onclick=()=>dialog.close();
    function cleanup(){
      signal.removeEventListener('abort',cleanup);
      bitmap.close();dialog.remove();
    }
    signal.addEventListener('abort',cleanup,{once:true});
    dialog.onclose=cleanup;
    const controls=element(dialog,'div','','wt-scan-controls');
    const select=field(controls,'材质',slot,info.slots.map(s=>s.slot));
    const counts=element(controls,'span');
    const canvas=element(dialog,'canvas');
    const {tileSize,columns}=info.atlas;
    canvas.width=canvas.height=tileSize;
    const ctx2d=canvas.getContext('2d');
    const readings=element(dialog,'div','','wt-scan-readings');
    readings.title='贴图识别结果仅供复核，指向绿框可查看零件和字形相似度';
    const skipped=element(dialog,'div','','wt-scan-readings');
    const reasons={noCoverage8k:'8K 面内无可用颜色',unavailable8k:'8K 补采不可用',noInteriorPair:'面内无可配对像素',unaligned:'两侧无法对齐',invalidOrOutside:'UV 退化或超界',
      materialBoundary:'材质边界',udim:'独立瓦片',unavailable:'无可用贴图'};
    const tools=element(dialog,'div','','wt-scan-controls wt-issues');
    const list=field(tools,'接缝','',[]);
    const locate=element(tools,'button','定位双面');
    const fix=element(tools,'button','生成修复层');
    const note=element(dialog,'div','','wt-scan-readings');
    let items=[];
    function highlight(){
      const issue=items[list.selectedIndex];
      note.hidden=!issue;
      if(!issue)return;
      ctx2d.save();
      for(const [x,y,u,v] of issue.edges){
        ctx2d.beginPath();
        ctx2d.arc((x+u)*tileSize/2,(y+v)*tileSize/2,8,0,Math.PI*2);
        ctx2d.lineWidth=2;ctx2d.strokeStyle='#fff';ctx2d.stroke();
      }
      ctx2d.restore();
      const m=issue.filtered2k,patch=issue.repair;
      note.textContent='独立采样 '+issue.independentPairs+' 对　过滤后 ΔE 平均 '+m.mean.toFixed(1)+' / 最大 '+m.max.toFixed(1)+
        (issue.maxDelta4k!=null?'　4K 最大色差 RGB '+issue.maxDelta4k:'')+
        (patch?'　'+patch.side/1024+'K 修复层 '+patch.pixels.length+' 像素，生成后请重新检查':'　仅定位复核');
      const protectedSlot=savedProtections(doc.id).some(r=>r.slot===issue.slots[0]);
      fix.disabled=!patch||!!protectedSlot;
      fix.title=fix.disabled?'此接缝仅供人工复核':'添加独立颜色图层，可撤销。请先核对是否为有意分色';
    }
    function paintMap(){
      const row=info.slots[select.selectedIndex];
      const col=row.tile%columns,line=Math.floor(row.tile/columns);
      ctx2d.drawImage(bitmap,col*tileSize,line*tileSize,tileSize,tileSize,0,0,tileSize,tileSize);
      highlight();
    }
    list.onchange=paintMap;
    const runIssue=fn=>ui.run(async()=>{
      try{await fn();}catch(error){note.textContent=error.message;}
    });
    locate.onclick=()=>runIssue(async()=>{
      const issue=items[list.selectedIndex];
      const response=await fetch('/api/projects/'+doc.id+'/paint/texture-sets',{signal});
      const inventory=await response.json();
      if(!response.ok||inventory.revision!==doc.revision)throw Error('工程已变化，请重新检查');
      const material=inventory.textureSets.find(t=>t.name===issue.slots[0]);
      await ui.verify();
      dialog.close();ui.dispose();
      ctx.locateSeam(issue,material);
    });
    fix.onclick=()=>runIssue(async()=>{
      const issue=items[list.selectedIndex],patch=issue.repair;
      if(!patch||fix.disabled)return;
      if(savedProtections(doc.id).some(r=>r.slot===issue.slots[0]))throw Error('材质已保护');
      const {layer,placement}=repairImage(patch);
      const blob=await new Promise(resolve=>layer.toBlob(resolve));
      if(!blob)throw Error('无法生成修复层');
      await ui.verify();
      const file=new File([blob],'接缝修复 '+issue.faces.join('-')+'.png',{type:'image/png'});
      await ctx.bridge.placeCandidate(file,{id:doc.id,revision:doc.revision,textureSet:issue.slots[0]},placement);
      dialog.close();ui.dispose();
    });
    let defaultCounts;
    function show(){
      const row=info.slots[select.selectedIndex];
      items=(info.issues??[]).filter(s=>s.slots[0]===row.slot)
        .sort((a,b)=>Number(b.review)-Number(a.review)||Number(b.sparseContrast)-Number(a.sparseContrast));
      tools.hidden=!items.length;
      list.replaceChildren(...items.map((s,i)=>new Option(
        (s.review?'色差':s.sparseContrast?'采样少':'过滤风险')+'　'+s.object+'　'+s.faces.join(' / '),String(i))));
      list.title=row.issueCount>items.length?'显示前 '+items.length+' / '+row.issueCount+' 段，完整记录见 seams.json':'';
      paintMap();
      const codes=new Map();
      for(const {source,content,partial} of row.labels){
        if(source==='raster'&&partial)codes.set(partial,(codes.get(partial)||0)+1);
        if(source==='raster'&&content)codes.set(content,(codes.get(content)||0)+1);
      }
      readings.hidden=!codes.size;
      readings.textContent='贴图读数　'+Array.from(codes,([text,n])=>n>1?text+' × '+n:text).join('　')+
        (row.labels.some(l=>l.partial)?'　□ 表示未辨认的字符':'');
      const omitted=Object.entries(row.skipped??{}).map(([key,n])=>n+' 段'+(reasons[key]??key));
      skipped.hidden=!omitted.length;
      skipped.textContent='未比色　'+omitted.join('，');
      counts.textContent=info.unavailable.includes(row.slot)?'无可用贴图，仅检查网格':
        (row.baseOnly?'仅基础贴图，':'')+row.sampled+' / '+row.seamEdges+' 段比色，'+(row.fineSampled?'4K 补采 '+row.fineSampled+' 段，':'')+
        (row.sampled8k?'8K 补采 '+row.sampled8k+' 段，':'')+(row.sparse??0)+' 段采样少，'+row.review+' 段待复核';
      defaultCounts=counts.title=counts.textContent;
      canvas.setAttribute('aria-label',row.slot+' UV 检查图');
    }
    canvas.onpointermove=event=>{
      const rect=canvas.getBoundingClientRect(),x=(event.clientX-rect.left)/rect.width,y=(event.clientY-rect.top)/rect.height;
      const hit=info.slots[select.selectedIndex].labels.find(({bounds:[l,t,r,b]})=>
        x>=l-5/tileSize&&x<=r+5/tileSize&&y>=t-5/tileSize&&y<=b+5/tileSize);
      const detail=hit?[hit.objects.join(' / ')||'未匹配零件',hit.content||hit.partial||'未能辨认',
        hit.similarity?'字形相似度 '+hit.similarity+'%':'',
        hit.rotation?'顺时针约 '+hit.rotation+'°':hit.boxAspect?'表面框宽高比约 '+hit.boxAspect.toFixed(2):''].filter(Boolean).join('，'):defaultCounts;
      if(counts.textContent!==detail)counts.textContent=counts.title=detail;
    };
    canvas.onpointerleave=()=>{counts.textContent=counts.title=defaultCounts;};
    select.onchange=show;
    if(select.selectedIndex<0)select.selectedIndex=0;
    show();
    if(activeExtension('serial-ocr')){
      try{
        const {mountOCR}=await import('./serial-ocr.mjs');
        if(signal.aborted)return;
        if(activeExtension('serial-ocr'))mountOCR({ui,dialog,canvas,select,slots:info.slots,paintMap});
      }catch{element(dialog,'div','OCR 插件不可用，基础检查仍可使用','wt-scan-readings');}
    }
    const legend=element(dialog,'div','','wt-scan-legend');
    for(const [text,color] of [['UV 接缝','#42c0dc'],['材质边界','#ce87ff'],['色差待复核','#ff7926'],['弱采样色差或过滤风险','#fcc945'],['文字与编号区域','#72ff68']]){
      element(legend,'span',text).style.setProperty('--mark',color);
    }
    const footer=element(dialog,'footer');
    element(footer,'span',summary);
    element(footer,'button','保存检查结果','primary').onclick=()=>downloadTexture(bundle,'inspection.zip');
    dialog.showModal();
  });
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
  function recipe(){
    const p=plan();
    if(extras.files.length)throw Error('预设无法携带补充 DDS，请使用「导出并校验」');
    // The resolved BLK already holds aliases, conflict choices and destination names.
    const sets=rows.flatMap(r=>r.read()).map(({slot,name,material,damage,fixed,colorFrom,normalFrom})=>
      ({slot,name,material,damage,fixed,colorFrom,normalFrom}));
    const skin={sets,bundle:p.name,template:p.blk,size:Number(size.value),flip:flip.checked,
      wtSource:mode.selectedIndex===0,bc3:format.selectedIndex===1,alpha:alpha.selectedIndex,
      protections:protection(doc,p,mode.selectedIndex===0)};
    if(readSkin(doc,skin,activeExtension('wt-protect')).plan.blk!==p.blk)
      throw Error('无法完整保留 BLK 映射，请使用「导出并校验」');
    if(!doc.source.uvSha256)throw Error('缺少 UV 指纹');
    return {version:1,uvSha256:doc.source.uvSha256,views:['left','right','front','top'],viewSize:512,skin};
  }
  ui.action('保存交付预设',async()=>{
    const preset=recipe();
    await ui.verify();
    downloadTexture(new Blob([JSON.stringify(preset,null,2)],{type:'application/json'}),preset.skin.bundle+'.delivery.json');
    status.textContent='已保存预设，含 '+preset.skin.protections.length+' 条原图保护规则';
  });
  const input=element(ui.actions,'input');
  input.type='file';input.accept='.json';input.hidden=true;
  input.onchange=()=>ui.run(async()=>{
    const file=input.files[0];input.value='';
    if(!file)return;
    if(file.size>1024*1024)throw Error('交付预设不能超过 1 MiB');
    const preset=JSON.parse(await file.text());
    if(preset.uvSha256!==doc.source.uvSha256)throw Error('UV 与预设不一致，请复核模型和贴图位置');
    const {plan,protections}=readSkin(doc,preset.skin,activeExtension('wt-protect'));
    function verifyProtection(){
      for(const rule of protection(doc,plan,preset.skin.wtSource)){
        const copy=protections.find(r=>r.slot===rule.slot);
        if(!copy||copy.model!==rule.model||copy.collection!==rule.collection)
          throw Error(rule.slot+' 的原图保护与预设不一致，请重新保存预设');
      }
    }
    verifyProtection();
    await ui.verify();
    status.classList.remove('wt-error');
    status.textContent='正在检查并交付 '+plan.name+'，生成涂装包、视图和报告…';
    const result=await requestDelivery({preset});
    verifyProtection();
    downloadTexture(result,plan.name+'.delivery.zip');
    status.textContent='已交付 '+plan.files.length+' 张 DDS、BLK、'+preset.views.length+' 个视角和报告'+
      (preset.glbSize?'，含 GLB':'')+(preset.checks?.length?'':'。未配置基准区域验收');
  });
  ui.action('按预设交付',()=>input.click());
  ui.action('复制 BLK',async()=>{
    await navigator.clipboard.writeText(plan().blk);
    status.textContent='已复制 BLK';
  });
  const submit=ui.action('导出并校验',async()=>{
    const p=plan();
    const protections=protection(doc,p,mode.selectedIndex===0);
    const checks=[];
    const file=await encode({id:doc.id,revision:doc.revision,plan:p,size:Number(size.value),protections,flip:flip.checked,
      wtSource:mode.selectedIndex===0,bc3:format.selectedIndex===1,alpha:alpha.selectedIndex},signal,status,checks);
    await ui.verify();
    checkProtection(doc,p,protections);
    downloadTexture(file,p.name+'.zip');
    const risks=checks.filter(c=>c.color).flatMap(c=>c.levels).filter(l=>l.risk>0);
    status.textContent=checks.length+' 张 DDS 已回读，BLK 引用和压缩包完整'+
      (risks.length?'。'+risks.length+' 个尺寸有接缝风险，最高 '+Math.max(...risks.map(r=>r.size))+' px':'')+
      (protections.length?' · 已保护 '+protections.length+' 个纹理集':'');
  },true);
  body.oninput=describe;describe();
}
