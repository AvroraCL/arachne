import {enhanceSelectMenu} from './paint-select.mjs';
import {createContextActions} from './area-chrome.mjs';
import {warpModes} from './image-warp.mjs';

// Layer picking stays separate from gestures. A late hover response must never
// select a layer or overwrite the outline after a document switch.
export function installMoveOptions({options,settings,stage,signal,context,point,select,layout,onChange,
  probe,probeHit,drawHover,isMoving,isDraft,transformMenu,onError}){
  const menu=createContextActions('画布操作',onError);
  const check=(label,checked)=>{
    const input=document.createElement('input'),wrap=document.createElement('label');
    input.type='checkbox';input.checked=checked;input.setAttribute('aria-label',label);
    wrap.className='document-move-snap';wrap.append(input,label);
    input.onchange=changed;
    return wrap;
  };
  const group=document.createElement('div'),mode=document.createElement('select');
  group.className='document-move-group';
  const auto=check('自动选择',settings.autoSelect!==false),handles=check('显示变换控件',!!settings.showHandles);
  mode.append(new Option('图层','layer'),new Option('组','group'));
  mode.setAttribute('aria-label','自动选择目标');
  mode.value=settings.selectGroup?'group':'layer';mode.onchange=changed;
  group.append(auto,mode,handles);options.prepend(group);enhanceSelectMenu(mode);
  const autoSelect=()=>auto.firstChild.checked;
  const showHandles=()=>handles.firstChild.checked;
  function resolve(state,id){
    if(mode.value!=='group'||!id)return id;
    const layers=state.image.layers;
    let layer=layers.find(item=>item.id===id);
    while(layer?.parentId)layer=layers.find(item=>item.id===layer.parentId);
    return layer?.id??id;
  }
  let timer,hover,query;
  function changed(){clear();onChange();layout();}
  function clear(){
    clearTimeout(timer);hover?.abort();hover=null;query?.abort();query=null;
    drawHover(null);
  }
  stage.addEventListener('pointerleave',clearHover,{signal});
  function clearHover(){clearTimeout(timer);hover?.abort();hover=null;drawHover(null);}
  stage.addEventListener('pointermove',event=>{
    clearHover();
    if(!isMoving()||isDraft()||event.buttons||!autoSelect()||event.target.closest('button,input,select'))return;
    const at=point(event);
    if(at.some(x=>x<0||x>1))return;
    timer=setTimeout(async()=>{
      const state=context();
      if(!state.enabled||state.mask||state.space||state.pendingMove||!isMoving()||isDraft())return;
      const controller=hover=new AbortController();
      const id=await probeHit(state,at,controller);
      if(hover===controller&&id&&!state.ids.includes(id)&&state.image===context().image)
        drawHover(state,state.image.layers.find(layer=>layer.id===id));
    },145);
  },{signal});
  stage.addEventListener('contextmenu',async event=>{
    if(!isMoving()||event.target.closest('button,input,select,.document-rulers,.document-guide-line'))return;
    event.preventDefault();event.stopPropagation();clear();
    if(isDraft()){menu.open(event,'自由变换',transformMenu());return;}
    const state=context(),at=point(event);
    if(!state.enabled||at.some(n=>n<0||n>1))return;
    const controller=query=new AbortController();
    try{
      const {hit,hits}=await probe(state,{point:at,resolution:512,allHits:true},controller);
      if(query!==controller||state.image!==context().image||!isMoving()||isDraft())return;
      const layers=state.image.layers,actions=[];
      for(const id of new Set(hits??[hit])){
        const layer=layers.find(item=>item.id===id);
        if(layer)actions.push({label:layer.name,run:()=>{
          if(context().image===state.image)select(id,event.shiftKey);
        }});
      }
      menu.open({clientX:event.clientX,clientY:event.clientY},'选择图层',actions.length?actions:[{label:'此处没有可见图层',enabled:false}]);
    }catch(error){if(!controller.signal.aborted)onError(error);}
  },{signal});
  signal.addEventListener('abort',()=>{clear();menu.dispose();},{once:true});
  return {resolve,autoSelect,showHandles,clear,clearHover,
    getState:()=>({autoSelect:autoSelect(),showHandles:showHandles(),selectGroup:mode.value==='group'})};
}

export function warpActions(run){
  return warpModes.map(([key,label])=>({label,run:()=>run(key)}));
}

export function pivotGrid(parent,choose){
  const grid=document.createElement('div');
  grid.className='layout-pivot-grid';grid.setAttribute('role','group');grid.setAttribute('aria-label','变换参考点');
  for(const [i,name] of ['左上','上中','右上','左中','中心','右中','左下','下中','右下'].entries()){
    const item=document.createElement('button');
    item.type='button';item.title='参考点 '+name;item.setAttribute('aria-label',item.title);
    item.onclick=()=>choose(i);grid.append(item);
  }
  parent.prepend(grid);
  return index=>Array.from(grid.children).forEach((item,i)=>item.setAttribute('aria-pressed',String(i===index)));
}
