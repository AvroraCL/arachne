import {createContextActions} from './area-chrome.mjs';
import {textureLayout} from './texture-layout.mjs';
import {boardUVReference,referenceState,referenceWarning} from './uv-drawing-reference.mjs';
import {boardGuide,rememberBoardGuide,openingWire} from './uv-drawing-board.mjs';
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

const strengths=[25,50,75,100];
export function guideSource(doc,documentId,saved){
  const scope=JSON.stringify([doc.id,documentId]);
  const prefs=saved?.scope===scope?saved:{};
  const supported=doc.source.format==='glb'&&!doc.source.preservedSurface;
  const current=supported&&prefs.current===true;
  const outline=current&&prefs.outline===true;
  const opacity=current&&strengths.includes(prefs.opacity)?prefs.opacity:100;
  const root=projectDocument(doc),{primary,name:auto}=guideTarget(doc,documentId);
  const slots=[primary,...Object.keys(root.paint.textureSets??{})];
  // A GLB texture set without an authored stack is still available in the UV editor.
  if(supported&&typeof prefs.material==='string'&&prefs.material&&!slots.includes(prefs.material))
    slots.push(prefs.material);
  const slot=slots.includes(prefs.slot)?prefs.slot:undefined;
  const name=slot??auto;
  const set=current&&Number.isSafeInteger(prefs.set)&&prefs.set>=0?prefs.set:0;
  const page=current&&Number.isSafeInteger(prefs.page)&&prefs.page>=1001?prefs.page:undefined;
  const image=root.paint.imageDocuments[documentId];
  const size=current?[image.width,image.height]:undefined;
  const layout=current?textureLayout(doc,name):undefined;
  // A brush stroke or a new layer must not cause a mesh read. Include only
  // the tile numbers, not their pixel edits, masks or history.
  const wireKey=JSON.stringify([doc.id,name,doc.source.reviewSource,doc.source.files?.[doc.source.reviewSource],
    doc.source.uvSha256,doc.modeling?.steps,current,size,set,page,layout?.tiles.map(t=>t.number)]);
  const key=wireKey+String(outline);
  return {doc,id:doc.id,revision:doc.revision,documentId,scope,slots,primary,auto,slot,name,
    supported,current,outline,opacity,set,page,size,layout,key,wireKey};
}

async function load(source,signal,choices,previous){
  if(source.current){
    const wire=openingWire(source);
    const {currentGuide}=await import('./image-uv-current.mjs');
    signal.throwIfAborted();
    return currentGuide(source,signal,choices,wire,previous);
  }
  const query=source.name===source.primary?'':'?textureSet='+encodeURIComponent(source.name);
  const response=await fetch('/api/projects/'+source.id+'/paint/uv-layout'+query,{signal});
  if(!response.ok)throw Error((await response.json()).error||'无法读取原 UV');
  return response.blob();
}

export function createImageUVGuide({submitEdit,writing,image,toggle,notice,options,read,onChange,report,saved,enabled=false}){
  let request=null,objectUrl=null,error=null,source=null,choices=null;
  let recalling=null;
  let normalEnabled=enabled,normalTarget=saved,lastScope=null;
  function restoreTarget(state,force=false){
    if(!state.doc||!state.documentId)return;
    const scope=JSON.stringify([state.doc.id,state.documentId]);
    if(scope===lastScope&&!force)return;
    lastScope=scope;
    const local=boardGuide(scope);
    enabled=local?local.enabled!==false:normalEnabled;
    saved=local??normalTarget;
    if(force)resolve(state,true);
  }
  function changed(){
    if(saved?.scope===lastScope&&saved.material){
      if(!rememberBoardGuide(lastScope,{...saved,enabled}))report(Error('无法保存到本机，UV 参考设置仅本次有效'));
    }
    else{normalEnabled=enabled;normalTarget=saved;}
    onChange();
  }
  const menu=createContextActions('UV 参考选项',report);
  menu.bindTrigger(options);
  function clear(){
    recalling?.abort();recalling=null;
    request?.abort();request=null;
    if(objectUrl)URL.revokeObjectURL(objectUrl);
    objectUrl=null;error=null;choices=null;
    image.removeAttribute('src');
  }
  function reference(doc=source.doc){
    const active=source?.doc===doc&&source?.current&&source.scope===lastScope;
    const slot=active?source.name:saved?.slot??saved?.material;
    const set=(active?choices?.set:undefined)??saved?.set??0;
    const page=(active?choices?.page:undefined)??saved?.page??1001;
    return boardUVReference(doc,{slot,set,page},active?choices?.wire:undefined);
  }
  function render(){
    const label=source?.outline?'当前 UV 轮廓':source?.current?'当前 UV 线稿':'原 UV 参考';
    image.style.opacity=source?.current?String(source.opacity/100):'';
    toggle.setAttribute('aria-label',label);
    toggle.setAttribute('aria-pressed',String(enabled&&!toggle.disabled));
    toggle.title=toggle.disabled?'打开图像文档后可查看 UV 参考':error?'UV 参考加载失败，单击重试':'显示或隐藏'+label;
    image.hidden=!enabled||toggle.disabled||!objectUrl;
    notice.hidden=!enabled||toggle.disabled||(!request&&!objectUrl&&!error);
    notice.dataset.error=String(!!error);
    if(notice.hidden)return;
    const info=source.current?'当前 UV '+((choices?.set??source.set)+1)+'  UDIM '+(choices?.page??1001)+(source.outline?'  仅轮廓':''):'原 UV  橙色保护区  红色共享 UV';
    notice.textContent=source.name+'  '+(error?'UV 参考加载失败，单击重试':request?'正在读取'+label+'…':info);
    if(recalling)notice.textContent='正在按原选面保存选区…';
    else if(source.current&&!request&&!error&&referenceState(saved?.anchor,reference())==='changed'){
      notice.dataset.error='true';
      notice.textContent='UV 已变化，请检查对齐　'+notice.textContent;
      toggle.title='画板与当前 UV 不同，请核对图层和已存选区后在参考选项中更新基准';
    }
    notice.title=error||notice.textContent;
    if(error)toggle.title=error+'，单击重试';
  }
  function resolve({doc,documentId},force=false){
    if(!force&&doc===source?.doc&&documentId===source?.documentId&&doc.revision===source?.revision)return;
    const next=guideSource(doc,documentId,saved);
    if(next.key!==source?.key){
      const reuse=next.wireKey===source?.wireKey&&choices?.packed?choices:null;
      clear();
      choices=reuse;
    }
    source=next;
  }
  function sync(){
    const state=read();
    restoreTarget(state);
    options.disabled=toggle.disabled=!state.visible;
    if(!state.visible||!enabled){
      if(request){request.abort();request=null;}
      if(choices?.packed)delete choices.packed;
      if(source&&(source.doc!==state.doc||source.documentId!==state.documentId)){clear();source=null;}
      render();return;
    }
    resolve(state);
    if(request||objectUrl||error){render();return;}
    const controller=request=new AbortController();
    render();
    void load(source,controller.signal,available=>{
      if(request===controller)choices=available;
    },choices).then(blob=>{
      if(request!==controller)return;
      objectUrl=URL.createObjectURL(blob);
      image.src=objectUrl;
    }).catch(failure=>{
      if(request===controller)error=failure.message;
    }).finally(()=>{
      if(request===controller){request=null;render();}
    });
  }
  async function recover(mark,faces){
    if(recalling||writing())return;
    const {doc,documentId,visible}=read();
    if(!visible||!enabled||doc!==source?.doc||documentId!==source.documentId||choices?.wire!==mark.wire)return;
    const controller=recalling=new AbortController();
    const {id,revision}=doc;
    render();
    try{
      const [{readGuideMesh},{recallUVSelection,confirmUVMask}]=await Promise.all([
        import('./image-uv-current.mjs'),import('./uv-drawing-selection.mjs')
      ]);
      const result=await readGuideMesh({id,revision,name:mark.slot,set:mark.set},controller.signal);
      const current=read();
      if(recalling!==controller||!enabled||!current.visible||current.documentId!==documentId)return;
      if(writing()||current.doc!==doc||current.doc.revision!==revision)throw Error('画板已变化，请重试');
      const op=recallUVSelection(faces,result,mark,documentId,doc.paint.imageDocuments[documentId],confirmUVMask);
      if(op&&await submitEdit(op,{id,revision})&&recalling===controller){
        recalling=null;
        render();
        notice.textContent='已存选区：'+op.patch.name+'　'+notice.textContent;
      }
    }catch(e){if(!controller.signal.aborted)throw e;}
    finally{if(recalling===controller){recalling=null;render();}}
  }
  options.onclick=()=>{
    const state=read();
    if(!state.visible)return;
    resolve(state);
    const {scope,current,supported,slot,slots,name,auto,outline,opacity}=source;
    const select=patch=>()=>{
      const now=read();
      if(!now.visible||now.doc.id!==state.doc.id||now.documentId!==state.documentId)return;
      saved={...(saved?.scope===scope?saved:{}),scope,...patch};
      resolve(now,true);enabled=true;sync();changed();
    };
    const item=(label,active,patch)=>({label,shortcut:active?'✓':'',run:select(patch)});
    const actions=[
      item('原 UV 参考',!current,{current:false}),
      {...item('当前 UV 线稿',current&&!outline,{current:true,outline:false}),enabled:supported,
        title:supported?'与 UV 编辑器的布局导出一致，仅叠加显示':'需要可编辑 UV 的 GLB 工程'},
      {...item('当前 UV 轮廓',outline,{current:true,outline:true}),enabled:supported,
        title:supported?'仅显示岛边界和孔洞，不显示内部网格':'需要可编辑 UV 的 GLB 工程'}
    ];
    if(slots.length>1)actions.push(null,{label:'纹理集',shortcut:name,children:[
      item('跟随图像绑定',!slot,{slot:undefined,page:undefined,set:0}),null,
      ...slots.map(n=>item(n,n===slot,{slot:n,page:undefined,set:0}))
    ],title:slot?'固定纹理集 '+slot:'当前跟随 '+auto});
    if(current&&choices?.sets.length>1)actions.push({label:'UV 通道',shortcut:'UV '+(choices.set+1),
      children:choices.sets.map(n=>item('UV '+(n+1),n===choices.set,{set:n,page:undefined}))});
    if(current&&choices?.pages.length&&(choices.pages.length>1||!choices.pages.includes(choices.page)))actions.push({
      label:'UDIM 瓦片',shortcut:String(choices.page),children:choices.pages.map(n=>item(String(n),n===choices.page,{page:n}))});
    if(current)actions.push(null,{label:'参考不透明度',shortcut:opacity+'%',
      children:strengths.map(n=>item(n+'%',n===opacity,{opacity:n}))});
    if(current&&choices?.wire&&!request&&!error){
      const mark=reference(),alignment=referenceState(saved?.anchor,mark),aligned=alignment==='same';
      const faces=saved?.faces;
      if(alignment==='changed'&&faces?.slot===mark.slot&&faces?.set===mark.set&&enabled&&submitEdit)actions.push({
        label:'按原选面另存新选区',enabled:!recalling&&!writing(),title:'按原来的模型表面和最新 UV 保存选区，不修改图层、当前选区或旧选区',
        run:()=>recover(mark,faces)
      });
      actions.push({label:'以当前 UV 为画板基准',enabled:!aligned,shortcut:aligned?'✓':'',
        title:'确认图层对齐后更新本机基准，不修改画板或已存选区',run:()=>{
          const now=read();
          if(!now.visible||now.doc!==source?.doc||source?.scope!==scope||choices?.wire!==mark.wire)return;
          if(!confirm('已核对画板与 '+mark.slot+' UV '+(mark.set+1)+' / '+mark.page+' 的对齐？只更新本机基准，不移动图层或已存选区。'))return;
          select({material:mark.slot,slot:mark.slot,anchor:mark,set:mark.set,page:mark.page})();
        }});
    }
    const rect=options.getBoundingClientRect();
    if(error)actions.push(null,{label:'隐藏参考',run:()=>{enabled=false;clear();sync();changed();}});
    menu.open({clientX:rect.left,clientY:rect.bottom+3},'UV 参考选项',actions);
  };
  toggle.onclick=()=>{
    if(error){error=null;sync();return;}
    enabled=!enabled;sync();changed();
  };
  return {sync,restore(){restoreTarget(read(),true);sync();},
    get enabled(){return normalEnabled;},get target(){return normalTarget;},
    bindingWarning(target){
      if(saved?.scope!==lastScope||!saved.material)return '';
      const {doc,documentId}=read();
      if(!doc||JSON.stringify([doc.id,documentId])!==saved.scope)return '';
      return referenceWarning(saved.anchor,reference(doc),target);
    },
    dispose(){menu.dispose();clear();}};
}
