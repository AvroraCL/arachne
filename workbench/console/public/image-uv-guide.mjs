import {createContextActions} from './area-chrome.mjs';
import {textureLayout} from './texture-layout.mjs';
import {drawingLinks} from './drawing-links.mjs';
import {projectDocument} from './material-focus.mjs';

// Views swap the active stack into paint.layers. Resolve nested smart-image
// references against the whole project before selecting a registered atlas.
export function guideTarget(view,documentId){
  const root=projectDocument(view),primary=root.source.material;
  const names=new Set(drawingLinks(root,documentId).map(b=>b.slot));
  const active=view.source.material;
  const name=names.has(active)?active:names.has(primary)?primary:
    names.values().next().value??(view.pendingTextureSet?primary:active);
  return {primary,name};
}

export function guideSource(doc,documentId,saved){
  const scope=JSON.stringify([doc.id,documentId]);
  const prefs=saved?.scope===scope?saved:{};
  const supported=doc.source.format==='glb'&&!doc.source.preservedSurface;
  const current=supported&&prefs.current===true;
  const root=projectDocument(doc),{primary,name:auto}=guideTarget(doc,documentId);
  const slots=[primary,...Object.keys(root.paint.textureSets??{})];
  const slot=slots.includes(prefs.slot)?prefs.slot:undefined;
  const name=slot??auto;
  const set=current&&Number.isSafeInteger(prefs.set)&&prefs.set>=0?prefs.set:0;
  const page=current&&Number.isSafeInteger(prefs.page)&&prefs.page>=1001?prefs.page:undefined;
  const image=root.paint.imageDocuments[documentId];
  const size=current?[image.width,image.height]:undefined;
  const layout=current?textureLayout(doc,name):undefined;
  // A brush stroke or a new layer must not cause a mesh read. Include only
  // the tile numbers, not their pixel edits, masks or history.
  const key=JSON.stringify([doc.id,name,doc.source.reviewSource,doc.source.files?.[doc.source.reviewSource],
    doc.source.uvSha256,doc.modeling?.steps,current,size,set,page,layout?.tiles.map(t=>t.number)]);
  return {doc,id:doc.id,revision:doc.revision,documentId,scope,slots,primary,auto,slot,name,
    supported,current,set,page,size,layout,key};
}

async function load(source,signal,choices){
  if(source.current){
    const {currentGuide}=await import('./image-uv-current.mjs');
    signal.throwIfAborted();
    return currentGuide(source,signal,choices);
  }
  const query=source.name===source.primary?'':'?textureSet='+encodeURIComponent(source.name);
  const response=await fetch('/api/projects/'+source.id+'/paint/uv-layout'+query,{signal});
  if(!response.ok)throw Error((await response.json()).error||'无法读取原 UV');
  return response.blob();
}

export function createImageUVGuide({image,toggle,notice,options,read,onChange,report,saved,enabled=false}){
  let request=null,objectUrl=null,error=null,source=null,choices=null;
  const menu=createContextActions('UV 参考选项',report);
  menu.bindTrigger(options);
  function clear(){
    request?.abort();request=null;
    if(objectUrl)URL.revokeObjectURL(objectUrl);
    objectUrl=null;error=null;choices=null;
    image.removeAttribute('src');
  }
  function render(){
    const label=source?.current?'当前 UV 线稿':'原 UV 参考';
    toggle.setAttribute('aria-label',label);
    toggle.setAttribute('aria-pressed',String(enabled&&!toggle.disabled));
    toggle.title=toggle.disabled?'打开图像文档后可查看 UV 参考':error?'UV 参考加载失败，单击重试':'显示或隐藏'+label;
    image.hidden=!enabled||toggle.disabled||!objectUrl;
    notice.hidden=!enabled||toggle.disabled||(!request&&!objectUrl&&!error);
    notice.dataset.error=String(!!error);
    if(notice.hidden)return;
    const info=source.current?'当前 UV '+((choices?.set??source.set)+1)+'  UDIM '+(choices?.page??1001):'原 UV  橙色保护区  红色共享 UV';
    notice.textContent=source.name+'  '+(error?'UV 参考加载失败，单击重试':request?'正在读取'+label+'…':info);
    notice.title=error||notice.textContent;
    if(error)toggle.title=error+'，单击重试';
  }
  function resolve({doc,documentId}){
    if(doc===source?.doc&&documentId===source?.documentId&&doc.revision===source?.revision)return;
    const next=guideSource(doc,documentId,saved);
    if(next.key!==source?.key)clear();
    source=next;
  }
  function sync(){
    const state=read();
    options.disabled=toggle.disabled=!state.visible;
    if(!state.visible||!enabled){
      if(request){request.abort();request=null;}
      if(source&&(source.doc!==state.doc||source.documentId!==state.documentId)){clear();source=null;}
      render();return;
    }
    resolve(state);
    if(request||objectUrl||error){render();return;}
    const controller=request=new AbortController();
    render();
    void load(source,controller.signal,available=>{
      if(request===controller)choices=available;
    }).then(blob=>{
      if(request!==controller)return;
      objectUrl=URL.createObjectURL(blob);
      image.src=objectUrl;
    }).catch(failure=>{
      if(request===controller)error=failure.message;
    }).finally(()=>{
      if(request===controller){request=null;render();}
    });
  }
  options.onclick=()=>{
    const state=read();
    if(!state.visible)return;
    resolve(state);
    const {scope,current,supported,slot,slots,name,auto}=source;
    const select=patch=>()=>{
      const now=read();
      if(!now.visible||now.doc.id!==state.doc.id||now.documentId!==state.documentId)return;
      saved={...(saved?.scope===scope?saved:{}),scope,...patch};
      source=null;enabled=true;sync();onChange();
    };
    const item=(label,active,patch)=>({label,shortcut:active?'✓':'',run:select(patch)});
    const actions=[
      item('原 UV 参考',!current,{current:false}),
      {...item('当前 UV 线稿',current,{current:true}),enabled:supported,
        title:supported?'与 UV 编辑器的布局导出一致，仅叠加显示':'需要可编辑 UV 的 GLB 工程'}
    ];
    if(slots.length>1)actions.push(null,{label:'纹理集',shortcut:name,children:[
      item('跟随图像绑定',!slot,{slot:undefined,page:undefined,set:0}),null,
      ...slots.map(n=>item(n,n===slot,{slot:n,page:undefined,set:0}))
    ],title:slot?'固定纹理集 '+slot:'当前跟随 '+auto});
    if(current&&choices?.sets.length>1)actions.push({label:'UV 通道',shortcut:'UV '+(choices.set+1),
      children:choices.sets.map(n=>item('UV '+(n+1),n===choices.set,{set:n,page:undefined}))});
    if(current&&choices?.pages.length&&(choices.pages.length>1||!choices.pages.includes(choices.page)))actions.push({
      label:'UDIM 瓦片',shortcut:String(choices.page),children:choices.pages.map(n=>item(String(n),n===choices.page,{page:n}))});
    const rect=options.getBoundingClientRect();
    if(error)actions.push(null,{label:'隐藏参考',run:()=>{enabled=false;clear();sync();onChange();}});
    menu.open({clientX:rect.left,clientY:rect.bottom+3},'UV 参考选项',actions);
  };
  toggle.onclick=()=>{
    if(error){error=null;sync();return;}
    enabled=!enabled;sync();onChange();
  };
  return {sync,get enabled(){return enabled;},get target(){return saved;},dispose(){menu.dispose();clear();}};
}
