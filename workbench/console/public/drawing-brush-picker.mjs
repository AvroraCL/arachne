import {brushFolders} from './drawing-brush-folders.mjs';
import {brushPresets} from './area-paint-controls.mjs';
import {drawBrushPreview,resourcePreview} from './paint-library-preview.mjs';

function readList(key){
  try{const items=JSON.parse(localStorage.getItem(key));if(Array.isArray(items))return items.filter(id=>typeof id==='string');}catch{}
  return [];
}
function saveList(key,items){try{localStorage.setItem(key,JSON.stringify(items));}catch{}}

export function drawingBrushPicker({project,host,button,add,setBrush,signal}){
  const doc=project.document,prefix='arachne-palette-'+doc.id;
  const favorites=new Set(readList(prefix+'-stars'));
  let recent=readList(prefix+'-recent'),filter='all';
  const choices=new Map();
  for(const [key,name] of [['hard','硬笔'],['soft','柔笔'],['scuff','磨损']]){
    const [worldRadius,uvRadius,hardness,opacity]=brushPresets[key];
    const patch={worldRadius,uvRadius,hardness,opacity};
    choices.set('builtin/'+key,{name,choose:()=>setBrush(patch),preview(){
      const canvas=document.createElement('canvas');
      drawBrushPreview(canvas,patch);return canvas;
    }});
  }
  for(const [id,item] of Object.entries(doc.paint.brushes??{})){
    choices.set(id,{name:item.name,choose:()=>project.selectResource({library:'brushes',id}),
      preview:()=>resourcePreview('brushes',item,asset=>'/api/projects/'+doc.id+'/paint/assets/'+asset)});
  }
  host.className='drawing-brush-picker';
  const bar=add(host,'div'),search=add(bar,'input');
  search.type='search';search.placeholder='搜索笔刷';search.setAttribute('aria-label',search.placeholder);
  const tabs=['全部','收藏','最近'].map((title,i)=>{
    const key=['all','stars','recent'][i];
    const tab=button(bar,title,()=>{filter=key;render();});
    tab.dataset.filter=key;return tab;
  });
  const ordered=brushFolders({key:prefix+'-folders-v1',choices,host,button,add,changed:render,signal});
  const list=add(host,'div'),cards=new Map();
  function card(id){
    if(cards.has(id))return cards.get(id);
    const item=choices.get(id),row=document.createElement('div');
    const choose=button(row,'',()=>{
      item.choose();
      recent=[id,...recent.filter(old=>old!==id)].slice(0,12);
      saveList(prefix+'-recent',recent);
      if(filter==='recent')render();
    });
    choose.title=item.name;choose.setAttribute('aria-label',item.name);
    choose.append(item.preview());add(choose,'span',item.name);
    const star=button(row,'',()=>{
      if(favorites.has(id))favorites.delete(id);else favorites.add(id);
      saveList(prefix+'-stars',[...favorites]);sync();
      if(filter==='stars')render();
    });
    function sync(){
      const active=favorites.has(id);
      star.title=(active?'取消收藏 ':'收藏 ')+item.name;
      star.setAttribute('aria-label',star.title);star.setAttribute('aria-pressed',String(active));
      star.textContent=active?'★':'☆';
    }
    sync();cards.set(id,row);return row;
  }
  function render(){
    for(const tab of tabs)tab.setAttribute('aria-pressed',String(tab.dataset.filter===filter));
    const query=search.value.trim().toLocaleLowerCase();
    const group=ordered(),members=new Set(group);
    const source=filter==='recent'?recent.filter(id=>members.has(id)):group;
    const ids=source.filter(id=>(filter!=='stars'||favorites.has(id))&&choices.get(id)?.name.toLocaleLowerCase().includes(query));
    list.replaceChildren();list.scrollTop=0;
    if(!ids.length){add(list,'span',query?'没有匹配的笔刷':filter==='stars'?'尚未收藏笔刷':filter==='recent'?'暂无使用记录':'分组内没有笔刷');return;}
    function more(){
      list.lastElementChild?.matches('button')&&list.lastElementChild.remove();
      for(const id of ids.splice(0,12))list.append(card(id));
      if(ids.length)button(list,'显示更多',more);
    }
    more();
  }
  search.oninput=render;render();
}
