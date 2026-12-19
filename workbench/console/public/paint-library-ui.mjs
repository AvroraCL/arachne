import {openInlineForm} from './popup-position.mjs';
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
  for(const [id,name] of [['materials','材质'],['brushes','笔刷'],['images','图片'],['smartMaterials','智能材质'],['smartMasks','智能蒙版']]){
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
  let draft;
  function editField(panel,anchor,input,value){
    const t=target();if(!t)return;
    draft={project,selectionGeneration,id:t.id,library:t.library,revision:read()?.revision};
    input.value=value;openInlineForm(panel,anchor,input);
  }
  function currentDraft(panel,t){
    if(!panel.matches(':popover-open'))return false;
    panel.hidePopover();
    return t&&canEdit()&&draft.project===project&&draft.selectionGeneration===selectionGeneration&&
      draft.id===t.id&&draft.library===t.library&&draft.revision===read()?.revision;
  }
  const rename=button('重命名',()=>{const item=current();if(!item||!canEdit())return;editField(dialog,rename,name,item.name);});
  const remove=button('删除',()=>mutate('remove'));
  const apply=button('创建填充层',()=>{if(picked&&canEdit())applyMaterial(picked);});
  apply.dataset.libraryFill='';
  const nodes=button('节点',()=>{if(!canEdit())return;if(openNodes){openNodes();return;}nodesOpen=!nodesOpen;remember();sync();changed();});nodes.setAttribute('aria-label','显示资源节点');
  const output=button('工程输出',()=>{if(!canEdit())return;picked=null;nodesOpen=false;remember();sync();changed();});output.title='查看合成后的工程输出节点';
  const scopeSelect=el('select');scopeSelect.setAttribute('aria-label','资源库范围');scopeSelect.append(new Option('当前项目','project'),new Option('个人','personal'));scopeSelect.value=scope;
  const savePersonal=button('保存到个人库',()=>void personal.save(kind,kind==='images'?selectedImage():picked));
  let filterKey='';
  const category=el('select');
  category.setAttribute('aria-label','筛选材质分类');
  const favorite=button('☆',()=>{
    const t=visibleTarget();
    if(t&&canEdit())return write([{op:'library',library:'materials',id:t.id,action:'update',patch:{favorite:!t.favorite}}]);
  });
  const classify=button('分类…',()=>{
    const t=visibleTarget();if(!t||!canEdit())return;
    editField(categoryDialog,classify,categoryName,t.category||'');
  },'设置材质分类');
  const categoryDialog=el('div','library-name-dialog'),categoryForm=el('form'),categoryName=el('input');
  const choices=el('datalist');choices.id='material-category-choices';
  categoryName.setAttribute('aria-label','材质分类');categoryName.setAttribute('list',choices.id);
  categoryName.maxLength=24;categoryName.placeholder='输入分类，留空取消分类';
  const categoryActions=el('div','bar'),categorySave=el('button','','保存');categorySave.type='submit';
  categoryActions.append(button('取消',()=>categoryDialog.hidePopover()),categorySave);
  categoryForm.append(el('strong','','设置材质分类'),categoryName,choices,categoryActions);
  categoryDialog.setAttribute('aria-label','设置材质分类');categoryDialog.popover='auto';categoryDialog.append(categoryForm);document.body.append(categoryDialog);
  categoryForm.onsubmit=async event=>{
    event.preventDefault();const t=visibleTarget();if(!currentDraft(categoryDialog,t))return;
    const value=categoryName.value.trim();
    if(category.value.startsWith('group:'))setSelectValue(category,'');
    await write([{op:'library',library:'materials',id:t.id,action:'update',patch:{category:value}}]);
  };
  const eligible=item=>kind!=='materials'||!category.value||
    (category.value==='favorites'?item.favorite:category.value==='none'?!item.category:category.value==='group:'+item.category);
  const searchText=item=>[item.name,item.category].filter(Boolean).join(' ');
  function syncCategories(doc){
    const names=[...new Set(Object.values(doc.paint.materials||{}).map(item=>item.category).filter(Boolean))].sort();
    const key=JSON.stringify(names);
    if(key===filterKey)return;
    filterKey=key;
    const value=category.value;
    category.replaceChildren(new Option('全部分类',''),new Option('我的收藏','favorites'),new Option('未分类','none'),
      ...names.map(name=>new Option(name,'group:'+name)));
    choices.replaceChildren(...[...new Set([...names,'金属','涂料','塑料','橡胶','织物','玻璃'])].map(name=>new Option(name,name)));
    setSelectValue(category,[...category.options].some(o=>o.value===value)?value:'');
  }
  const resourceActions=[favorite,classify,create,fromMaps,capture,duplicate,rename,remove,apply,nodes,output,savePersonal];
  tools.append(...resourceActions);bar.append(tabs,scopeSelect,category,search,tools);host.append(bar,grid);
  enhanceSelectMenu(category);
  const categoryBox=category.closest('.custom-select');categoryBox.classList.add('library-category');
  category.onchange=()=>{sync();changed();};
  enhanceSelectMenu(scopeSelect,{menuIcon:optionIcons({project:'folder',personal:'star'})});scopeSelect.closest('.custom-select').classList.add('library-scope');
  scopeSelect.onchange=()=>{if(!canEdit()){setSelectValue(scopeSelect,scope);return;}selectionGeneration++;scope=scopeSelect.value;
    if(scope==='project'&&['smartMaterials','smartMasks'].includes(kind)){kind='materials';picked=null;remember();}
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
      if(result.resource.kind==='smartMasks')return true;
      if(result.resource.kind==='smartMaterials')packet.showSmart(result.resource.id);
      else if(result.resource.kind==='images'){showImages();onImportedImage?.(result.resource.id);}
      else{
        search.value=projectQuery;
        select(result.resource.kind,result.resource.id);
        revealSelectedResource(grid,focus);
      }
    }
  });
  const dialog=el('div','library-name-dialog'),form=el('form'),name=el('input'),heading=el('strong','','重命名资源'),actions=el('div','bar');
  name.required=true;name.maxLength=100;name.setAttribute('aria-label','资源名称');
  actions.append(button('取消',()=>dialog.hidePopover()));const confirm=el('button','','保存');confirm.type='submit';actions.append(confirm);form.append(heading,name,actions);dialog.setAttribute('aria-label','重命名资源');dialog.popover='auto';dialog.append(form);document.body.append(dialog);
  form.onsubmit=async e=>{e.preventDefault();const t=target();if(!currentDraft(dialog,t))return;await write([{op:'library',library:t.library,id:t.id,action:'update',patch:{name:name.value.trim()}}]);};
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
    if(['materials','brushes','images','smartMaterials','smartMasks'].includes(next))kind=next;
    if(scope==='project'&&['smartMaterials','smartMasks'].includes(kind)){kind='materials';picked=null;}
    setSelectValue(scopeSelect,scope);
    search.value=typeof state.query==='string'?state.query.slice(0,120):'';
    selectionGeneration++;gridKey='';sync();changed();
    return ()=>{if(mountedView===onChange){mountedView=null;selectionGeneration++;}};
  }
  const current=()=>{const entries=read()?.paint[kind];return entries&&Object.hasOwn(entries,picked)?entries[picked]:null;};
  function target(){const item=current();return scope==='project'&&item?{library:kind,id:picked,...item}:null;}
  function visibleTarget(){
    const item=target();
    return item&&eligible(item)&&matchesSearch(searchText(item),searchTerms(search.value))?item:null;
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
    if(library==='materials'&&(!eligible(read().paint[library][id])||kind!==library))setSelectValue(category,'');
    selectionGeneration++;
    scope='project';setSelectValue(scopeSelect,scope);
    kind=library;picked=id;nodesOpen=true;if(library==='brushes')brushKey='';remember();sync();changed({force:true});rememberView();
  }
  function sync(){
    const doc=read();if(!doc)return;
    if(project!==doc.id){
      selectionGeneration++;project=doc.id;picked=null;brushKey='';gridKey='';setSelectValue(category,'');
      try{
        const saved=JSON.parse(localStorage.getItem('arachne-library:'+project));
        if(saved&&['materials','brushes','images',...(scope==='personal'?['smartMaterials','smartMasks']:[])].includes(saved.kind)){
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
      b.hidden=['smartMaterials','smartMasks'].includes(b.dataset.library)&&!isPersonal;
    }
    for(const b of resourceActions)b.disabled=!canEdit();
    syncCategories(doc);
    categoryBox.hidden=kind!=='materials'||isPersonal;
    favorite.hidden=classify.hidden=categoryBox.hidden;
    const visibleItem=visibleTarget();
    favorite.disabled=classify.disabled=!canEdit()||!visibleItem;
    favorite.dataset.favorite=String(!!visibleItem?.favorite);
    favorite.textContent=visibleItem?.favorite?'★':'☆';
    favorite.title=visibleItem?.favorite?'取消收藏材质':'收藏材质';
    favorite.setAttribute('aria-label',favorite.title);
    favorite.setAttribute('aria-pressed',favorite.dataset.favorite);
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
    const entries=filterSearch(Object.entries(doc.paint[kind]||{}).filter(([,item])=>eligible(item)),terms,([,item])=>searchText(item));
    const key=JSON.stringify([project,kind,entries,terms,category.value]);
    if(key!==gridKey){
      gridKey=key;
      const focused=grid.contains(document.activeElement)?document.activeElement.dataset.resourceId:null;
      grid.replaceChildren(...entries.map(([id,item])=>{
        const tile=button('',()=>{if(canEdit())select(kind,id);},item.name);
        tile.className='library-tile';tile.dataset.resourceId=id;
        if(kind==='materials'){
          bindMaterialTile(tile,id,read,canEdit);
          tile.toggleAttribute('data-favorite',!!item.favorite);
          tile.title+=(item.category?' · '+item.category:'')+' · 移动鼠标查看反光';
          tile.ondblclick=()=>{if(canEdit())applyMaterial(id);};
        }else tile.title=item.name+' · 应用于后续笔触';
        tile.append(resourcePreview(kind,item,asset=>'/api/projects/'+doc.id+'/paint/assets/'+asset),el('span','library-name',item.name));
        return tile;
      }));
      if(!entries.length){
        const filtered=terms.length||category.value&&kind==='materials';
        const empty=el('div','library-empty');
        if(filtered){
          empty.append(el('span','','没有匹配的资源'),button('清除筛选',()=>{
            search.value='';if(kind==='materials')setSelectValue(category,'');sync();rememberView();
          }));
        }else{
          const label=kind==='materials'?'材质':'笔刷';
          empty.append(el('span','','还没有'+label),button('新建'+label,()=>create.click()));
          if(kind==='materials')empty.append(button('从贴图创建',()=>fromMaps.click()));
        }
        grid.append(empty);
      }
      if(focused)grid.querySelector('[data-resource-id="'+CSS.escape(focused)+'"]')?.focus({preventScroll:true});
    }
    if(!terms.length&&!(kind==='materials'&&category.value)){
      for(const action of grid.querySelectorAll('.library-empty button'))action.disabled=!canEdit();
    }
    for(const tile of grid.querySelectorAll('.library-tile'))tile.setAttribute('aria-pressed',String(tile.dataset.resourceId===picked));
  }
  search.oninput=()=>{sync();rememberView();};
  function showImages(){selectionGeneration++;scope='project';setSelectValue(scopeSelect,scope);kind='images';picked=null;gridKey='';remember();sync();changed();rememberView();}
  function saveSmart(id,resourceKind='smartMaterials'){
    selectionGeneration++;scope='personal';setSelectValue(scopeSelect,scope);
    kind=resourceKind;picked=null;search.value='';gridKey='';
    try{localStorage.setItem('arachne-library-scope',scope);}catch{}
    remember();sync();changed();rememberView();
    return personal.save(resourceKind,id);
  }
  return {sync,select,target,visibleTarget,showImages,saveSmart,getView,mountView};
}
