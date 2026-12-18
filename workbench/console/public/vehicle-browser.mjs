import {createViewportModelLoader} from './viewport-model-loader.mjs';
import {createPreviewViewport} from './viewport-preview.mjs';
import {appearanceGroups,vehicleParts} from './vehicle-parts.mjs';
import {independentMaterials} from './vehicle-object-import.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {studio} from './studio-runtime.mjs';

const tr=(zh,en)=>studio.locale==='en'?en:zh;
const normalize=s=>s.toLowerCase().replace(/[\s_.\-​]/g,'');
const regions={usa:'美国',us:'美国',uk:'英国',germ:'德国',ussr:'苏联',cn:'中国',jp:'日本',fr:'法国',it:'意大利',sw:'瑞典',il:'以色列',isr:'以色列'};
const region=code=>code?tr(regions[code]??code.toUpperCase(),code.toUpperCase()):tr('未标注','Unmarked');
const types={aircrafts:tr('航空','Aircraft'),tanks:tr('地面','Ground'),ships:tr('海上','Naval')};
const key='arachne.wt-assets.root';
// Bound GPU memory while browsing. The import request uses the full selected limit.
const previewSize=1024;
function releaseUnusedScene(scene){
  scene.traverse(object=>{
    object.geometry?.dispose();
    for(const material of [object.material??[]].flat()){
      for(const map of Object.values(material))if(map?.isTexture){
        map.dispose();map.image?.close?.();
      }
      material.dispose();
    }
  });
}
async function request(packageDigest,command,args,signal,rebuild=false){
  const response=await fetch('/api/extensions',{method:'POST',signal,
    headers:{'Content-Type':'application/json','X-Arachne-Panel':'extensions'},
    body:JSON.stringify({action:'model-source',packageDigest,command:'wt-assets.'+command,args,rebuild})});
  if(!response.ok)throw Error((await response.json()).error);
  return response;
}
function textureFeedback(stage){
  const panel=document.createElement('div');
  panel.className='vehicle-texture-feedback';panel.hidden=true;
  panel.innerHTML='<span id="vehicle-texture-phase" aria-live="polite"></span><span></span>'+
    '<div role="progressbar" aria-labelledby="vehicle-texture-phase"></div>';
  stage.append(panel);
  const [phase,detail,bar]=panel.children;
  let clock,dismiss;
  function reset(){
    clearInterval(clock);clearTimeout(dismiss);dismiss=null;
    panel.hidden=true;bar.hidden=false;
    bar.removeAttribute('aria-valuenow');bar.removeAttribute('aria-valuemax');
    detail.textContent='';phase.textContent='';
  }
  function begin(signal){
    // The plugin returns one GLB after conversion. Only image decoding has a known total.
    signal.addEventListener('abort',reset,{once:true});
    const since=performance.now();
    phase.textContent=tr('正在加载贴图','Loading textures');
    panel.hidden=false;
    clock=setInterval(()=>{
      detail.textContent=Math.floor((performance.now()-since)/1000)+tr(' 秒',' s');
    },1000);
  }
  function decoded(done,total){
    if(panel.hidden||dismiss)return;
    if(done===1){
      clearInterval(clock);
      phase.textContent=tr('正在解码贴图','Decoding textures');
    }
    detail.textContent=done+' / '+total;
    bar.setAttribute('aria-valuemax',total);
    bar.setAttribute('aria-valuenow',done);
    bar.style.setProperty('--fraction',done/total);
  }
  function finish(warning){
    if(panel.hidden)return;
    clearInterval(clock);
    if(warning){
      bar.hidden=true;detail.textContent='';
      phase.textContent=warning;
    }else{
      phase.textContent=tr('贴图已加载','Textures loaded');
    }
    dismiss=setTimeout(()=>{panel.hidden=true;},warning?3500:550);
  }
  return {begin,decoded,finish};
}
export function openVehicles(digest,create,activate){
  if(document.querySelector('.vehicle-browser'))return;
  if(!document.getElementById('vehicle-styles')){
    const link=document.createElement('link');
    link.id='vehicle-styles';link.rel='stylesheet';link.href='/vehicle-browser.css';document.head.append(link);
  }
  const dialog=document.createElement('dialog');
  dialog.className='vehicle-browser';dialog.setAttribute('aria-labelledby','vehicle-title');
  dialog.innerHTML='<header><strong id="vehicle-title"></strong><span></span></header>'+
    '<div class="vehicle-path"><input type="text"><button></button></div>'+
    '<div class="vehicle-content"><div class="vehicle-library"><input type="search" autofocus>'+
    '<div class="vehicle-filter"><select></select><select></select></div>'+
    '<div class="vehicle-list" role="listbox" tabindex="0"></div></div>'+
    '<div class="vehicle-detail"><div class="vehicle-stage editor-viewport-stage"><span class="vehicle-message"></span></div>'+
    '<div class="vehicle-settings"><label><span></span><select></select></label><label><span></span><select></select></label></div></div></div>'+
    '<footer><span role="status"></span><button></button><button class="primary"></button></footer>';
  const find=selector=>dialog.querySelector(selector);
  const root=find('input[type=text]'),search=find('input[type=search]'),scan=find('.vehicle-path button');
  const [kind,country,lod,size]=dialog.querySelectorAll('select');
  const list=find('.vehicle-list'),status=find('[role=status]'),stage=find('.vehicle-stage span');
  const cancel=find('footer button'),submit=find('.primary');
  const text=(node,value)=>node.textContent=value;
  text(find('strong'),tr('导入模型　战争雷霆','Import Model　War Thunder'));
  text(scan,tr('更新索引','Refresh index'));text(cancel,tr('取消','Cancel'));text(submit,tr('导入为新工程','Import as New Project'));
  scan.title=tr('检查新增、变更和移除的资源包。按住 Shift 点击可重建全部索引。','Check for changes. Shift-click to rebuild the entire index.');
  root.value=localStorage.getItem(key)??'';
  root.placeholder=tr('自动检测，或输入 War Thunder 安装目录','Auto-detect or enter the War Thunder directory');
  search.placeholder=tr('搜索中文名、英文名或模型 ID','Search name or model ID');
  root.setAttribute('aria-label',root.placeholder);search.setAttribute('aria-label',search.placeholder);
  list.setAttribute('aria-label',tr('载具','Vehicles'));
  function choices(select,label,rows){
    select.setAttribute('aria-label',label);select.replaceChildren(...rows.map(([value,title])=>new Option(title,value)));
    if(select.closest('label'))text(select.closest('label').querySelector('span'),label);
  }
  choices(kind,tr('类型','Type'),[['',tr('所有类型','All types')],...Object.entries(types)]);
  choices(country,tr('资源包地区','Pack region'),[['',tr('所有地区','All regions')]]);
  choices(lod,tr('模型精度','Detail'),[0,1,2].map(i=>[i,'LOD '+i]));
  choices(size,tr('导入贴图上限','Import textures'),[[2048,'2K'],[4096,'4K'],[1024,'1K'],[0,tr('仅模型','Geometry only')]]);
  document.body.append(dialog);
  for(const select of [kind,country,lod,size])enhanceSelectMenu(select);
  dialog.showModal();
  let all=[],rows=[],selected,loadedRoot='',preview,timer,task,loading=false,committing=false,scanning=false;
  const summary=find('header span');
  let indexState='';
  const feedback=textureFeedback(find('.vehicle-stage'));
  function importLabel(count){
    text(submit,count===undefined?tr('导入为新工程','Import as New Project'):
      tr('导入所选物体','Import Selected')+' ('+count+')');
  }
  const parts=vehicleParts(find('.vehicle-library'),tr,(hidden,count)=>{
    preview.exclude(hidden);
    importLabel(count);
    submit.disabled=loading||!parts.canImport();
  },object=>preview.highlight(object),find('.vehicle-stage'),find('.vehicle-settings'));
  let shown=null;
  const wrap=document.createElement('label'),repeatUV=document.createElement('input');
  repeatUV.type='checkbox';
  wrap.append(repeatUV,tr('超界 UV 平铺','Repeat UVs'));
  wrap.title=tr('无底色贴图时平铺超界 UV，保留原坐标。UDIM 请勿勾选','Repeat untextured UVs outside 0–1. Leave off for UDIM.');
  find('.vehicle-settings').append(wrap);
  const controls=[root,scan,search,kind,country,lod,size,repeatUV];
  function lock(busy){
    loading=busy;
    parts.objects.lock(busy);
    for(const control of controls)control.disabled=busy;
    list.inert=parts.root.inert=busy;submit.disabled=busy||!selected||!parts.canImport();
  }
  function start(){
    clearTimeout(timer);task?.abort();task=new AbortController();return task.signal;
  }
  function fail(e,signal){if(!signal.aborted)text(status,e.message);}
  function args(item,resolution){return {root:loadedRoot,pack:item.pack,name:item.name,lod:Number(lod.value),size:resolution};}
  async function showModel(item,resolution,signal){
    const r=await request(digest,'model',args(item,resolution),signal);
    const bytes=await r.arrayBuffer();signal.throwIfAborted();
    // Outstanding image decodes can outlive selection changes. Keep counts per request.
    const loader=createViewportModelLoader({embeddedOnly:true});
    if(resolution)loader.manager.onProgress=(_,done,total)=>{
      if(!signal.aborted)feedback.decoded(done,total);
    };
    const {scene}=await loader.parseAsync(bytes,'');
    let mapped=false;
    if(resolution)scene.traverse(o=>{
      if(o.isMesh&&[o.material].flat().some(m=>m?.map))mapped=true;
    });
    if(signal.aborted||resolution&&!mapped){
      releaseUnusedScene(scene);
      signal.throwIfAborted();
      throw Error(tr('未能解码底色贴图','Could not decode color textures'));
    }
    let groups;
    try{groups=appearanceGroups(scene);}catch(error){releaseUnusedScene(scene);throw error;}
    preview??=createPreviewViewport(find('.vehicle-stage'),find('.vehicle-settings'),tr,parts.locate);
    preview.show(scene,{textured:mapped,preserveView:shown===item});
    parts.attach(groups);
    shown=item;
    text(stage,'');
    return Number(r.headers.get('X-Arachne-Missing'));
  }
  const hint=tr('中键旋转 · Shift + 中键平移 · 滚轮缩放','MMB orbit · Shift + MMB pan · Scroll to zoom');
  async function previewItem(item,signal){
    const label=item.name+'  ·  ';
    try{
      if(shown!==item||!Number(size.value))await showModel(item,0,signal);
      signal.throwIfAborted();
      if(!Number(size.value)){text(status,label+hint);return;}
      feedback.begin(signal);
      text(status,label+tr('正在加载贴图…','Loading textures…')+'  ·  '+hint);
      const missing=await showModel(item,previewSize,signal);
      signal.throwIfAborted();
      const info=missing?tr('缺少 '+missing+' 张贴图',missing+' textures missing'):tr('预览上限 1K','1K preview limit');
      feedback.finish(missing?info:null);
      text(status,label+info+'  ·  '+hint);
    }catch(e){
      if(signal.aborted)return;
      if(shown===item){
        feedback.finish(tr('贴图加载失败，保留模型预览','Textures failed to load · Keeping model preview'));
        text(status,label+tr('保留模型预览 · ','Keeping model preview · ')+e.message);
      }
      else{text(stage,tr('无法预览','Preview unavailable'));fail(e,signal);}
    }
  }
  function pick(index){
    const signal=start();selected=rows[index];parts.begin(selected);
    importLabel(parts.objects.active()?0:undefined);
    submit.disabled=!selected||!parts.canImport();
    preview?.clear();shown=null;
    list.querySelector('[aria-selected=true]')?.setAttribute('aria-selected','false');
    const row=list.children[index];
    if(row){
      row.setAttribute('aria-selected','true');list.setAttribute('aria-activedescendant',row.id);
      row.scrollIntoView({block:'nearest'});
    }else list.removeAttribute('aria-activedescendant');
    text(status,selected?.name??'');
    text(stage,selected?tr('读取模型…','Loading…'):tr('没有匹配的载具','No matching vehicles'));
    if(selected)timer=setTimeout(()=>previewItem(selected,signal),180);
  }
  function append(){
    const start=list.children.length,fragment=document.createDocumentFragment();
    for(const [i,item] of rows.slice(start,start+100).entries()){
      const row=document.createElement('div'),label=document.createElement('span'),meta=document.createElement('small');
      row.setAttribute('role','option');row.id='vehicle-'+(i+start);row.title=item.name+'\n'+item.pack;
      text(label,item.title);text(meta,types[item.kind]+' · '+region(item.country));
      row.append(label,meta);fragment.append(row);
    }
    list.append(fragment);
  }
  function filter(previous){
    if(loading||scanning)return;
    const q=normalize(search.value);
    rows=all.filter(x=>(!kind.value||kind.value===x.kind)&&(!country.value||country.value===region(x.country))&&x.search.includes(q));
    text(summary,indexState+rows.length+' / '+all.length);
    const index=previous?Math.max(0,rows.findIndex(x=>x.pack===previous.pack&&x.name===previous.name)):0;
    list.replaceChildren();list.scrollTop=0;
    do{append();}while(list.children.length<=index&&list.children.length<rows.length);
    pick(index);
  }
  async function refresh(rebuild=false){
    const previous=selected,previousCountry=country.value;
    const signal=start();
    scanning=true;scan.disabled=submit.disabled=true;selected=shown=null;all=[];rows=[];list.replaceChildren();preview?.clear();
    parts.begin(null);
    text(summary,'');summary.title='';indexState='';
    text(status,'');text(stage,rebuild?tr('正在重建索引…','Rebuilding index…'):tr('正在检查本地资源…','Checking local assets…'));
    try{
      const path=root.value.trim();
      const catalog=await (await request(digest,'catalog',{root:path},signal,rebuild)).json();
      signal.throwIfAborted();
      parts.setArtwork(catalog.artwork);
      loadedRoot=catalog.root;root.value=loadedRoot;
      if(path)localStorage.setItem(key,loadedRoot);else localStorage.removeItem(key);
      const stats=catalog.stats;
      if(stats){
        const changes=stats.scanned+stats.removed;
        const label=stats.cold?tr('索引已建立','Indexed'):changes||stats.relabel?tr('索引已更新','Updated'):tr('索引已复用','Up to date');
        indexState=(catalog.persisted===false?tr('索引未保存','Index not saved'):label)+' · ';
        summary.title=tr(`资源包　复用 ${stats.reused}　扫描 ${stats.scanned}　移除 ${stats.removed}　跳过 ${catalog.skipped}`,
          `Packs: ${stats.reused} reused, ${stats.scanned} scanned, ${stats.removed} removed, ${catalog.skipped} skipped`);
      }
      if(catalog.skipped||!catalog.translated)indexState+=tr('部分资源不可读 · ','Partial catalogue · ');
      all=catalog.items.map(x=>({...x,kind:x.pack.split('/')[0],title:tr(x.label?.[1],x.label?.[0])||x.label?.[0]||x.name,
        search:normalize([x.name,...(x.label??[])].join(' '))}));
      const countries=[...new Set(all.map(x=>region(x.country)))].sort();
      choices(country,tr('资源包地区','Pack region'),[['',tr('所有地区','All regions')],...countries.map(c=>[c,c])]);
      if(countries.includes(previousCountry)){country.value=previousCountry;syncSelectMenu(country);}
      scanning=false;scan.disabled=false;filter(previous);
    }catch(e){if(!signal.aborted)text(stage,tr('请检查游戏目录','Check game directory'));fail(e,signal);}
    finally{if(!signal.aborted){scanning=false;scan.disabled=false;}}
  }
  async function proceed(){
    if(!selected||loading||scanning||!parts.canImport())return;
    const signal=start();lock(true);
    text(status,tr('正在转换模型与贴图…','Converting model and textures…'));
    try{
      const selection=parts.selection();
      const r=await request(digest,selection?'selection':'model',{...args(selected,Number(size.value)),...selection},signal);
      const blob=await r.blob();
      signal.throwIfAborted();
      const data=await independentMaterials(blob,parts.objects.split());
      const file=new File([data],selected.name.replace(/[^\p{L}\d_-]/gu,'_').slice(0,96)+'.glb',{type:'model/gltf-binary'});
      signal.throwIfAborted();
      const missing=Number(r.headers.get('X-Arachne-Missing'));
      if(missing&&!window.confirm(tr('缺少 '+missing+' 张贴图，仍要导入吗？',missing+' textures missing. Continue?'))){
        text(status,tr('已取消导入','Import cancelled'));return;
      }
      committing=true;cancel.disabled=true;text(status,tr('正在创建涂装工程…','Creating paint project…'));
      if(await create(file,status,repeatUV.checked)){dialog.close();activate();}
    }catch(e){fail(e,signal);}
    finally{committing=false;cancel.disabled=false;lock(false);}
  }
  list.onscroll=()=>{if(list.scrollTop+list.clientHeight>=list.scrollHeight-100)append();};
  list.onclick=e=>{const row=e.target.closest('[role=option]');if(row&&row.getAttribute('aria-selected')!=='true')pick(Number(row.id.slice(8)));};
  list.ondblclick=e=>{if(e.target.closest('[role=option]'))void proceed();};
  list.onkeydown=search.onkeydown=e=>{
    if(e.key==='Enter'){e.preventDefault();void proceed();return;}
    if(!['ArrowUp','ArrowDown'].includes(e.key)||!rows.length)return;
    e.preventDefault();const i=Math.max(0,Math.min(rows.length-1,rows.indexOf(selected)+(e.key==='ArrowDown'?1:-1)));
    if(i>=list.children.length)append();pick(i);
  };
  kind.onchange=country.onchange=search.oninput=()=>filter();
  lod.onchange=()=>{if(selected)pick(rows.indexOf(selected));};
  let geometryOnly=false;
  size.onchange=()=>{
    if(geometryOnly===(size.value==='0'))return;
    geometryOnly=size.value==='0';
    if(selected)void previewItem(selected,start());
  };
  root.oninput=()=>{start();scanning=false;scan.disabled=false;indexState='';summary.title='';all=[];filter();text(stage,tr('按回车挂载目录','Press Enter to mount'));};
  root.onkeydown=e=>{if(e.key==='Enter')void refresh();};
  scan.onclick=event=>refresh(event.shiftKey);submit.onclick=proceed;
  cancel.onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(committing)e.preventDefault();};
  dialog.onclose=()=>{clearTimeout(timer);task?.abort();preview?.dispose();dialog.remove();};
  void refresh();
}
