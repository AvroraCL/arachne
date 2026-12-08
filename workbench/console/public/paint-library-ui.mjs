import {bindMaterialTile,syncFillAction} from './smart-material-placement.mjs';
import {createMaterialMapDialog} from './material-map-dialog.mjs';
import {chromeButton} from './area-chrome.mjs';
import {optionIcons} from './workspace-icons.mjs';
import {defaultLibraryMaterial,defaultBrushGraph,evaluateBrushGraph} from './paint-library.mjs';
import {createPersonalShelf} from './personal-library-client.mjs';
import {enhanceSelectMenu,setSelectValue} from './paint-select.mjs';
import {enableResourceGridKeys,enableResourceSearchKeys,revealSelectedResource,resourcePreview} from './paint-library-preview.mjs';
import {filterSearch,matchesSearch,searchTerms} from './search-picker.mjs';

const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e;};
export function createPaintLibrary({host,read,write,saveMap,uploadMaps,canEdit,selectedLayer,brushSettings,applyBrush,changed,applyMaterial,openNodes=null,fillDestination,selectedImage=()=>null,importResource,onImportedImage,prepareSmartApply}){
  let kind='materials',picked=null,project=null,brushKey='',gridKey='',nodesOpen=true,selectionGeneration=0,mountedView=null;
  let initialScope='project';try{initialScope=localStorage.getItem('arachne-library-scope')==='personal'?'personal':'project';}catch{}
  let scope=initialScope;
  const bar=el('div','library-bar'),tabs=el('div','library-tabs'),tools=el('div','library-actions'),grid=el('div','library-grid');
  enableResourceGridKeys(grid);
  tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','资源库');
  const search=el('input','editor-search-field');search.type='search';search.placeholder='搜索资源';search.setAttribute('aria-label','搜索资源');
  enableResourceSearchKeys(search);
  function button(text,action,label){const b=el('button','',text);b.type='button';b.onclick=action;if(label)b.setAttribute('aria-label',label);return b;}
  for(const [id,name] of [['materials','材质'],['brushes','笔刷'],['images','图片'],['smartMaterials','智能材质']]){
    const b=button(name,()=>{if(!canEdit())return;selectionGeneration++;kind=id;picked=null;gridKey='';remember();sync();changed();rememberView();});b.dataset.library=id;b.setAttribute('role','tab');tabs.append(b);
  }
  const create=button('＋ 新建',()=>mutate('create'));
  const mapDialog=createMaterialMapDialog({
    read,origin:()=>{const doc=read();return doc&&{id:doc.id,revision:doc.revision};},upload:uploadMaps,
    save:async(patch,origin)=>{
      const id=crypto.randomUUID(),selection=selectionGeneration;
      await saveMap([{op:'library',library:'materials',id,action:'create',patch}],origin);
      if(read()?.id===origin.id&&selection===selectionGeneration){
        search.value='';
        select('materials',id);
      }
    }
  });
  const fromMaps=chromeButton(button('从贴图创建材质',()=>mapDialog.open()),'image');
  const capture=button('保存当前',()=>mutate('capture'));capture.title='将当前图层材质值或笔刷参数保存为独立资源';
  const duplicate=button('复制',()=>mutate('duplicate'));
  const rename=button('重命名',()=>{const item=current();if(!item||!canEdit())return;name.value=item.name;dialog.showModal();name.select();});
  const remove=button('删除',()=>mutate('remove'));
  const apply=button('创建填充层',()=>{if(picked&&canEdit())applyMaterial(picked);});
  apply.dataset.libraryFill='';
  const nodes=button('节点',()=>{if(!canEdit())return;if(openNodes){openNodes();return;}nodesOpen=!nodesOpen;remember();sync();changed();});nodes.setAttribute('aria-label','显示资源节点');
  const output=button('工程输出',()=>{if(!canEdit())return;picked=null;nodesOpen=false;remember();sync();changed();});output.title='查看合成后的工程输出节点';
  const scopeSelect=el('select');scopeSelect.setAttribute('aria-label','资源库范围');scopeSelect.append(new Option('当前项目','project'),new Option('个人','personal'));scopeSelect.value=scope;
  const savePersonal=button('保存到个人库',()=>void personal.save(kind,kind==='images'?selectedImage():picked));
  const resourceActions=[create,fromMaps,capture,duplicate,rename,remove,apply,nodes,output,savePersonal];
  tools.append(...resourceActions);bar.append(tabs,scopeSelect,search,tools);host.append(bar,grid);
  enhanceSelectMenu(scopeSelect,{menuIcon:optionIcons({project:'folder',personal:'star'})});scopeSelect.closest('.custom-select').classList.add('library-scope');
  scopeSelect.onchange=()=>{if(!canEdit()){setSelectValue(scopeSelect,scope);return;}selectionGeneration++;scope=scopeSelect.value;
    if(scope==='project'&&kind==='smartMaterials'){kind='materials';picked=null;remember();}
    try{localStorage.setItem('arachne-library-scope',scope);}catch{}sync();changed();rememberView();};
  const personal=createPersonalShelf({
    host,read,canEdit,fillDestination,
    importResource:async(item,revision,placement)=>{
      const selection=selectionGeneration,image=selectedImage();
      const showSmart=item.kind==='smartMaterials'?prepareSmartApply():null;
      const result=await importResource(item,revision,placement);
      return result===false?false:{result,selection,image,showSmart};
    },
    onImported:(packet,projectId,projectQuery,focus)=>{
      if(read()?.id!==projectId||packet.selection!==selectionGeneration||packet.image!==selectedImage())return false;
      const result=packet.result;
      if(result.resource.kind==='smartMaterials')packet.showSmart(result.resource.id);
      else if(result.resource.kind==='images'){showImages();onImportedImage?.(result.resource.id);}
      else{
        search.value=projectQuery;
        select(result.resource.kind,result.resource.id);
        revealSelectedResource(grid,focus);
      }
    }
  });
  const dialog=el('dialog','library-name-dialog'),form=el('form'),name=el('input'),heading=el('strong','','重命名资源'),actions=el('div','bar');
  name.required=true;name.maxLength=100;name.setAttribute('aria-label','资源名称');
  actions.append(button('取消',()=>dialog.close()));const confirm=el('button','','保存');confirm.type='submit';actions.append(confirm);form.append(heading,name,actions);dialog.append(form);document.body.append(dialog);
  form.onsubmit=async e=>{e.preventDefault();const t=target();if(!t||!canEdit())return;dialog.close();await write([{op:'library',library:t.library,id:t.id,action:'update',patch:{name:name.value.trim()}}]);};
  function remember(){try{localStorage.setItem('arachne-library:'+project,JSON.stringify({kind,picked,nodesOpen}));}catch{}}
  const rememberView=()=>mountedView?.();
  const getView=()=>({kind:kind==='images'?'assets':kind,scope,query:search.value.slice(0,120),personalId:personal.selectedId});
  function mountView(state,fallback,onChange){
    mountedView=onChange;
    const type=state.kind||fallback;
    const next=type==='assets'?'images':type;
    const nextScope=['project','personal'].includes(state.scope)?state.scope:initialScope;
    if(scope!==nextScope||kind!==next)picked=null;
    scope=nextScope;
    personal.restoreSelection(state.personalId);
    if(['materials','brushes','images','smartMaterials'].includes(next))kind=next;
    if(scope==='project'&&kind==='smartMaterials'){kind='materials';picked=null;}
    setSelectValue(scopeSelect,scope);
    search.value=typeof state.query==='string'?state.query.slice(0,120):'';
    selectionGeneration++;gridKey='';sync();changed();
    return ()=>{if(mountedView===onChange){mountedView=null;selectionGeneration++;}};
  }
  const current=()=>{const entries=read()?.paint[kind];return entries&&Object.hasOwn(entries,picked)?entries[picked]:null;};
  function target(){const item=current();return scope==='project'&&item?{library:kind,id:picked,...item}:null;}
  function visibleTarget(){
    const item=target();
    return item&&matchesSearch(item.name,searchTerms(search.value))?item:null;
  }
  async function mutate(action){
    const doc=read();if(!doc||!canEdit())return;
    if(action==='remove')return write([{op:'library',library:kind,id:picked,action:'remove'}]);
    const id=crypto.randomUUID(),item=current(),library=kind,isBrush=library==='brushes',selection=selectionGeneration;
    const referenced=selectedLayer()?.materialId&&doc.paint.materials?.[selectedLayer().materialId];
    const graph=action==='duplicate'?structuredClone(item.graph):action==='capture'&&!isBrush&&referenced?structuredClone(referenced.graph):isBrush?defaultBrushGraph(action==='capture'?brushSettings():{}):defaultLibraryMaterial(action==='capture'?(selectedLayer()?.values||doc.paint.base):undefined);
    const patch={name:action==='duplicate'?item.name.slice(0,95)+' · 副本':isBrush?'新笔刷':'新材质',graph};
    if(await write([{op:'library',library,id,action:'create',patch}])!==false&&read()?.id===doc.id&&selection===selectionGeneration)select(library,id);
  }
  function select(library,id){
    if(!Object.hasOwn(read()?.paint[library]||{},id))return;
    selectionGeneration++;
    scope='project';setSelectValue(scopeSelect,scope);
    kind=library;picked=id;nodesOpen=true;if(library==='brushes')brushKey='';remember();sync();changed({force:true});rememberView();
  }
  function sync(){
    const doc=read();if(!doc)return;
    if(project!==doc.id){
      selectionGeneration++;project=doc.id;picked=null;brushKey='';gridKey='';
      try{
        const saved=JSON.parse(localStorage.getItem('arachne-library:'+project));
        if(saved&&['materials','brushes','images',...(scope==='personal'?['smartMaterials']:[])].includes(saved.kind)){
          if(!mountedView)kind=saved.kind;
          if(kind===saved.kind){picked=saved.picked;nodesOpen=saved.nodesOpen!==false;}
        }
      }catch{}
    }
    if(picked&&!current()){picked=null;brushKey='';}
    const item=current();
    if(scope==='project'&&kind==='brushes'&&item&&canEdit()){const key=JSON.stringify([project,picked,item.graph]);if(key!==brushKey){applyBrush(evaluateBrushGraph(item.graph));brushKey=key;}}
    const images=kind==='images',isPersonal=scope==='personal';
    const imageLibrary=document.getElementById('image-library');
    imageLibrary.hidden=!images||isPersonal;
    if(imageLibrary._leasedShelf)imageLibrary._leasedShelf.hidden=!images||isPersonal;
    grid.hidden=images||isPersonal;
    document.getElementById('shader-editor').toggleAttribute('data-library-open',!isPersonal&&!!item&&nodesOpen);
    personal.set({kind,query:search.value,active:isPersonal});
    for(const b of tabs.children){
      b.setAttribute('aria-selected',String(b.dataset.library===kind));
      b.hidden=b.dataset.library==='smartMaterials'&&!isPersonal;
    }
    for(const b of resourceActions)b.disabled=!canEdit();
    const visibleItem=visibleTarget();
    for(const b of [duplicate,rename,remove])b.disabled||=!visibleItem;
    const referenced=kind==='materials'&&doc.paint.layers.some(layer=>layer.materialId===picked);
    remove.disabled||=referenced;remove.title=referenced?'材质仍被填充层引用，请先解除引用':'删除资源';
    for(const b of [create,capture,duplicate,rename,remove,nodes,output])b.hidden=images;
    apply.hidden=fromMaps.hidden=kind!=='materials';syncFillAction(apply,fillDestination(),!!visibleItem&&!apply.disabled);nodes.disabled||=!visibleItem;nodes.setAttribute('aria-pressed',String(nodesOpen));
    if(isPersonal)for(const b of resourceActions)b.hidden=true;
    else savePersonal.hidden=false;
    savePersonal.disabled=!canEdit()||personal.working||!(images?selectedImage():visibleItem);
    search.hidden=images&&!isPersonal;
    if(isPersonal)return;
    const terms=searchTerms(search.value);
    const entries=filterSearch(Object.entries(doc.paint[kind]||{}),terms,([,item])=>item.name);
    const key=JSON.stringify([project,kind,entries,terms]);
    if(key!==gridKey){
      gridKey=key;
      const focused=grid.contains(document.activeElement)?document.activeElement.dataset.resourceId:null;
      grid.replaceChildren(...entries.map(([id,item])=>{
        const tile=button('',()=>{if(canEdit())select(kind,id);},item.name);
        tile.className='library-tile';tile.dataset.resourceId=id;
        if(kind==='materials'){
          bindMaterialTile(tile,id,read,canEdit);
          tile.ondblclick=()=>{if(canEdit())applyMaterial(id);};
        }else tile.title=item.name+' · 应用于后续笔触';
        tile.append(resourcePreview(kind,item,asset=>'/api/projects/'+doc.id+'/paint/assets/'+asset),el('span','library-name',item.name));
        return tile;
      }));
      if(!entries.length)grid.append(el('p','library-empty',terms.length?'没有匹配的资源':`还没有${kind==='materials'?'材质':'笔刷'}`));
      if(focused)grid.querySelector('[data-resource-id="'+CSS.escape(focused)+'"]')?.focus({preventScroll:true});
    }
    for(const tile of grid.querySelectorAll('.library-tile'))tile.setAttribute('aria-pressed',String(tile.dataset.resourceId===picked));
  }
  search.oninput=()=>{sync();rememberView();};
  function showImages(){selectionGeneration++;scope='project';setSelectValue(scopeSelect,scope);kind='images';picked=null;gridKey='';remember();sync();changed();rememberView();}
  function saveSmart(id){
    selectionGeneration++;scope='personal';setSelectValue(scopeSelect,scope);
    kind='smartMaterials';picked=null;search.value='';gridKey='';
    try{localStorage.setItem('arachne-library-scope',scope);}catch{}
    remember();sync();changed();rememberView();
    return personal.save('smartMaterials',id);
  }
  return {sync,select,target,visibleTarget,showImages,saveSmart,getView,mountView};
}
