import {boardSpace} from './drawing-board-space.mjs';
import {imageCompositionSpace} from './image-color-spaces.mjs';
import {imageDisplaySpace,preferredDisplaySpace,writeDisplayRGB} from './image-display-rgb.mjs';
import {imageViewGeometry,previewDimensions} from './image-document-size.mjs';
import {workspaceIcons} from './workspace-icons.mjs';

function element(tag,cls,text){
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text)node.textContent=text;
  return node;
}
function button(label,action,icon){
  const node=element('button',null,label);
  node.type='button';node.onclick=action;
  if(icon){node.title=label;node.setAttribute('aria-label',label);node.innerHTML=workspaceIcons[icon];}
  return node;
}

// Crop windows and output sizes are independent of the 4096 editing grid.
// Use a larger saved composite for free boards, never a full canvas for a
// thumbnail. A zoom or pan only changes the placement of the same preview.
function previewSize(image,free){
  const geometry=imageViewGeometry(image),target=free?384:160;
  return [256,512].find(size=>Math.max(...previewDimensions(geometry,size))>=target)??1024;
}
async function preview({id,revision},documentId,image,resolution,signal){
  const geometry=imageViewGeometry(image);
  const response=await fetch('/api/projects/'+id+'/paint/image-live',{
    method:'POST',headers:{'Content-Type':'application/json'},signal,
    body:JSON.stringify({revision,documentId,resolution,documentView:!!geometry})
  });
  if(!response.ok||response.status===204)throw Error('预览暂不可用');
  const bytes=await response.arrayBuffer();
  signal.throwIfAborted();
  const [w,h]=previewDimensions(geometry,resolution);
  if(bytes.byteLength!==w*h*4)throw Error('预览尺寸不符');
  const canvas=element('canvas');
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext('2d',{colorSpace:preferredDisplaySpace()});
  const space=imageCompositionSpace(image),display=imageDisplaySpace(space,ctx.getContextAttributes?.().colorSpace);
  const pixels=new ImageData(new Uint8ClampedArray(bytes),w,h,{colorSpace:display});
  writeDisplayRGB(pixels.data,pixels.data,space,false,display);
  ctx.putImageData(pixels,0,0);
  return canvas;
}

function observePreviews(grid,doc,signal){
  const visible=new Set(),loading=new Set(),requested=new Map();
  function refresh(){
    if(signal.aborted)return;
    const free=grid.closest('.board-free')!==null;
    for(const box of visible){
      if(loading.size>=2)break;
      if(loading.has(box))continue;
      const id=box.dataset.documentId,image=doc.paint.imageDocuments[id];
      const size=previewSize(image,free);
      if(requested.get(box)>=size)continue;
      requested.set(box,size);loading.add(box);
      preview(doc,id,image,size,signal).then(canvas=>{
        if(!signal.aborted)box.replaceChildren(canvas);
      }).catch(()=>{
        if(!signal.aborted&&!box.childElementCount)box.textContent='预览暂不可用';
      }).finally(()=>{loading.delete(box);refresh();});
    }
  }
  const observer=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries){
      if(isIntersecting)visible.add(target);else visible.delete(target);
    }
    refresh();
  },{root:grid});
  for(const box of grid.querySelectorAll('[data-document-id]'))observer.observe(box);
  signal.addEventListener('abort',()=>{observer.disconnect();visible.clear();},{once:true});
  return refresh;
}

// The overview is local to the editor. Browsing, switching and reopening a
// closed tab do not issue project commands or reorder saved documents.
export function showBoardOverview({project,signal,limit,canSwitch,open,create,edit,batchExport,layouts=new Map(),onChange=()=>{}}){
  if(!canSwitch()||signal.aborted)return;
  const doc=project.document,entries=Object.entries(doc.paint.imageDocuments??{});
  const active=project.imageContext?.documentId,full=entries.length>=limit;
  const life=new AbortController(),dialog=element('dialog','image-size-dialog board-overview');
  const content=element('div','board-content');
  dialog.style.width=(18+Math.min(4,Math.max(2,entries.length))*204)+'px';
  dialog.setAttribute('aria-label','画板总览');
  const heading=element('h3',null,'画板总览'),grid=element('div','board-grid');
  const status=element('output'),footer=element('footer');
  const close=()=>dialog.close();
  const add=button('新建图像',()=>{if(canSwitch()){close();create();}});
  add.className='primary';add.disabled=full;
  if(full)add.title='已达工程图像文档上限';
  heading.append(element('span',null,entries.length+' / '+limit),button('关闭画板总览',close,'close'));
  const batch=button('批量导出…',()=>{if(canSwitch()){close();batchExport();}});
  batch.disabled=!entries.length;
  footer.append(status,batch,add);
  content.append(heading,grid,footer);dialog.append(content);
  function choose(id){
    if(!canSwitch()||doc.id!==project.document?.id||!Object.hasOwn(project.document.paint.imageDocuments??{},id))return;
    close();open(id);
  }
  async function commit(id,action){
    if(!canSwitch()||dialog.hasAttribute('aria-busy'))return;
    dialog.setAttribute('aria-busy','true');grid.inert=footer.inert=true;
    try{
      if(project.document?.id!==doc.id||project.document?.revision!==doc.revision)throw Error('工程已变化，请重新打开画板总览');
      const destination=await edit(id,action);
      if(!dialog.open)return;
      if(destination)choose(destination);else close();
    }catch(error){status.textContent=error.message;}
    finally{dialog.removeAttribute('aria-busy');grid.inert=footer.inert=false;}
  }
  function rename(id,name,label){
    const input=element('input');
    input.setAttribute('aria-label','画板名称');input.value=name;input.maxLength=100;
    label.replaceWith(input);input.focus();input.select();
    let cancelled=false;
    input.onblur=()=>{
      input.replaceWith(label);
      const value=input.value.trim();
      if(!cancelled&&dialog.open&&value&&value!==name)void commit(id,{action:'update',patch:{name:value}});
    };
    input.onkeydown=event=>{
      event.stopPropagation();
      if(event.isComposing)return;
      if(event.key==='Escape'){event.preventDefault();cancelled=true;input.blur();}
      if(event.key==='Enter'){
        event.preventDefault();
        if(input.value.trim())input.blur();
      }
    };
  }
  for(const [id,image] of entries){
    const card=element('div','board-card'),box=element('span','board-preview','加载中…');
    const select=button('',()=>choose(id)),label=element('strong',null,image.name);
    box.dataset.documentId=id;
    select.setAttribute('aria-label','打开画板 '+image.name);
    select.setAttribute('aria-current',String(active===id));
    select.title=image.name;
    select.append(box,element('small',null,image.width+' × '+image.height+' px'));
    const duplicate=button('复制 '+image.name,()=>commit(id,{action:'duplicate',newDocumentId:crypto.randomUUID()}),'copy');
    duplicate.disabled=full;
    if(full)duplicate.title=add.title;
    const change=()=>rename(id,image.name,label);
    label.title=image.name;label.ondblclick=change;
    select.onkeydown=event=>{if(event.key==='F2'){event.preventDefault();event.stopPropagation();change();}};
    const actions=element('div','board-actions');
    if(active&&active!==id){
      const place=button('关联至当前画板 '+image.name,()=>commit(id,{
        action:'placeDocument',target:active,newLayerId:crypto.randomUUID()
      }),'chain');
      place.title='在当前画板中置入关联实例，双击可编辑源稿';
      actions.append(place);
    }
    actions.append(button('重命名 '+image.name,change,'pen'),duplicate);
    card.append(select,label,actions);
    grid.append(card);
  }
  if(!entries.length)grid.append(element('p',null,'工程中还没有图像文档'));
  dialog.addEventListener('close',()=>{
    life.abort();dialog.remove();signal.removeEventListener('abort',close);
  },{once:true});
  signal.addEventListener('abort',close,{once:true});
  document.body.append(dialog);dialog.showModal();
  const refresh=observePreviews(grid,doc,life.signal);
  if(entries.length)boardSpace({dialog,heading,grid,footer,entries,active,signal:life.signal,choose,refresh,
    element,button,saved:layouts.get(doc.id),save(snapshot){
      layouts.delete(doc.id);layouts.set(doc.id,snapshot);
      if(layouts.size>32)layouts.delete(layouts.keys().next().value);
      onChange();
    }
  });
  else add.focus();
}
