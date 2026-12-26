import {createBoardLayout} from './drawing-board-layout.mjs';
import {canvasWheelFactor} from './uv-selection-geometry.mjs';
import {enhanceSelectMenu,setSelectValue} from './paint-select.mjs';

// The same cards, previews and document commands serve both the compact grid
// and the free layout. Layout undo is intentionally local to the overview.
export function boardSpace({dialog,heading,grid,footer,entries,active,signal,choose,refresh,saved,save,button,element}){
  if(!entries.length)return;
  const cards=new Map(entries.map(([id],i)=>[id,grid.children[i]]));
  const current=cards.has(active)?active:entries[0][0];
  const preview=id=>cards.get(id).querySelector('button[aria-current]');
  const viewport=()=>[grid.clientWidth,grid.clientHeight];
  const gridWidth=dialog.style.width;
  let selected=current,free=false,space=false,layout,drag,saveTimer,clicked;
  const past=[],future=[];
  const modes=element('div','board-modes');
  const tiled=button('网格',()=>mode(false)),loose=button('自由布局',()=>mode(true));
  modes.append(tiled,loose);heading.lastElementChild.before(modes);
  const nav=element('div','board-nav'),list=element('select');
  list.setAttribute('aria-label','定位画板');
  for(const [id,image] of entries)list.append(new Option(image.name,id));
  list.onchange=()=>{select(list.value);fit(selected);};
  const centre=button('定位所选',()=>fit(selected),'focus'),all=button('适应全部',()=>fit(),'fit');
  const undo=button('撤销排布',()=>travel(past,future),'undo'),redo=button('重做排布',()=>travel(future,past),'redo');
  const arrange=button('自动排列',()=>{remember(layout.snapshot());layout.reset(viewport());update();});
  const percent=button('100%',()=>zoom(1));
  percent.setAttribute('aria-label','原始缩放');percent.className='board-zoom';
  const smaller=button('−',()=>zoom(layout.view.scale/1.25)),larger=button('+',()=>zoom(layout.view.scale*1.25));
  smaller.setAttribute('aria-label','缩小视图');larger.setAttribute('aria-label','放大视图');
  centre.title='定位所选 (F)';all.title='适应全部 (Home)';
  nav.append(list,centre,all,element('span','board-rule'),smaller,percent,larger,
    element('span','board-rule'),undo,redo,arrange);
  grid.before(nav);enhanceSelectMenu(list,{reselect:true});
  const hint=element('span','board-help','拖动排布，双击进入画板绘制，Shift+Home 返回原位');
  footer.prepend(hint);
  grid.tabIndex=-1;
  function persist(){
    clearTimeout(saveTimer);saveTimer=null;
    if(layout)save({free,...layout.snapshot()});
  }
  signal.addEventListener('abort',()=>{if(saveTimer)persist();},{once:true});
  function draw(){
    const {scale,pan}=layout.view;
    const pitch=24*2**(Math.log2(scale)%1);
    grid.style.setProperty('--space-ui',Math.min(1,1/scale));
    grid.style.setProperty('--space-pitch',pitch+'px');
    grid.style.setProperty('--space-x',pan[0]%pitch+'px');
    grid.style.setProperty('--space-y',pan[1]%pitch+'px');
    for(const [id,{position:[x,y]}] of layout.boards){
      const left=x*scale+pan[0],top=y*scale+pan[1];
      cards.get(id).style.transform='translate('+left+'px,'+top+'px) translate(-50%,-50%) scale('+scale+')';
    }
    percent.textContent=+(scale*100).toFixed(scale<.1?2:0)+'%';
    undo.disabled=!past.length;redo.disabled=!future.length;
  }
  function update(){
    draw();
    clearTimeout(saveTimer);saveTimer=setTimeout(persist,160);
  }
  function fit(id){
    layout.fit(viewport(),id);update();
    preview(selected).focus({preventScroll:true});
  }
  function zoom(scale,x,y){
    layout.zoom(scale,x,y);update();
  }
  function select(id){
    if(!cards.has(id))return;
    selected=id;setSelectValue(list,id);
    for(const key of cards.keys())preview(key).setAttribute('aria-pressed',String(key===id));
  }
  function mode(enabled,initial=false){
    hold(false);
    free=enabled;nav.hidden=hint.hidden=!free;
    dialog.classList.toggle('board-free',free);
    dialog.style.width=free?'':gridWidth;
    tiled.setAttribute('aria-pressed',String(!free));loose.setAttribute('aria-pressed',String(free));
    if(free){
      layout??=createBoardLayout(entries,saved,viewport());
      for(const [id,{w,h,width,height}] of layout.boards){
        const card=cards.get(id);
        card.style.width=width+'px';card.style.height=height+'px';
        card.style.setProperty('--sheet-width',w+'px');card.style.setProperty('--sheet-height',h+'px');
      }
      select(selected);draw();
      grid.focus({preventScroll:true});
    }else{
      for(const [id,card] of cards){
        card.removeAttribute('style');
        preview(id).removeAttribute('aria-pressed');
      }
      preview(selected).focus();
    }
    if(!initial){
      if(free)refresh();
      persist();
    }
  }
  function remember(snapshot){
    past.push(snapshot);if(past.length>40)past.shift();
    future.length=0;
  }
  function travel(from,to){
    if(!from.length)return;
    to.push(layout.snapshot());
    layout=createBoardLayout(entries,from.pop(),viewport());update();
  }
  function hold(on){
    space=on;grid.classList.toggle('board-hand',on);
  }
  function finish(cancel=false){
    if(!drag)return;
    const {snapshot,moved,id,target,pointer}=drag;
    clicked=!cancel&&!moved&&id?target:null;
    drag=null;grid.classList.remove('board-drag');
    if(target.hasPointerCapture(pointer))target.releasePointerCapture(pointer);
    if(!moved)return;
    if(cancel)layout=createBoardLayout(entries,snapshot,viewport());
    else if(id)remember(snapshot);
    update();
  }
  grid.addEventListener('pointerdown',event=>{
    if(!free||drag||![0,1].includes(event.button)||event.target.closest('input,.board-actions,strong'))return;
    event.preventDefault();
    const target=event.target.closest('button[aria-current]')??grid;
    const id=target!==grid&&event.button===0&&!space?target.querySelector('[data-document-id]').dataset.documentId:null;
    if(saveTimer)persist();
    if(id)select(id);
    (id?target:grid).focus({preventScroll:true});
    const rect=grid.getBoundingClientRect(),ratio=grid.clientWidth/rect.width;
    drag={id,target,ratio,pointer:event.pointerId,x:event.clientX*ratio,y:event.clientY*ratio,
      pan:id?layout.boards.get(id).position:layout.view.pan,snapshot:layout.snapshot()};
    target.setPointerCapture(event.pointerId);
  });
  grid.addEventListener('pointermove',event=>{
    if(!drag||drag.pointer!==event.pointerId)return;
    const clientX=event.clientX*drag.ratio,clientY=event.clientY*drag.ratio;
    if(!drag.moved&&Math.hypot(clientX-drag.x,clientY-drag.y)<3)return;
    drag.moved=true;grid.classList.add('board-drag');
    layout.move(drag,{clientX,clientY});draw();
  });
  grid.addEventListener('pointerup',event=>{if(drag?.pointer===event.pointerId)finish();});
  grid.addEventListener('lostpointercapture',event=>{if(drag?.pointer===event.pointerId)finish(true);});
  grid.addEventListener('pointercancel',()=>finish(true));
  window.addEventListener('blur',()=>{finish(true);hold(false);},{signal});
  grid.addEventListener('click',event=>{
    const target=event.target.closest('button[aria-current]');
    if(!free||!target)return;
    event.stopPropagation();
    if(!event.detail||event.detail===2&&clicked===target)choose(target.querySelector('[data-document-id]').dataset.documentId);
  },true);
  grid.addEventListener('wheel',event=>{
    if(!free)return;
    event.preventDefault();
    if(drag)return;
    const box=grid.getBoundingClientRect();
    zoom(layout.view.scale*canvasWheelFactor(event.deltaY,.0015,event.deltaMode,box.height,1),
      ((event.clientX-box.left)/box.width-.5)*grid.clientWidth,
      ((event.clientY-box.top)/box.height-.5)*grid.clientHeight);
  },{passive:false});
  dialog.addEventListener('keydown',event=>{
    if(!free||grid.inert||event.defaultPrevented||event.isComposing||event.target.closest('input,select,.custom-select,.custom-select-menu'))return;
    const key=event.key.toLowerCase(),mod=event.ctrlKey||event.metaKey;
    const inSpace=event.target===grid||event.target.matches('button[aria-current]');
    if(drag){if(key==='escape')finish(true);}
    else if(event.altKey)return;
    else if(mod&&key==='z')event.shiftKey?travel(future,past):travel(past,future);
    else if(mod&&key==='y')travel(future,past);
    else if(key==='home'||key==='0')fit();
    else if(key==='1')zoom(1);
    else if(key==='+'||key==='=')larger.click();
    else if(key==='-')smaller.click();
    else if(mod)return;
    else if(key==='f')fit(selected);
    else if(key===' '&&inSpace)hold(true);
    else if(key==='enter'&&event.target===grid)choose(selected);
    else if(key==='f2')cards.get(selected).querySelector('strong').ondblclick();
    else if(key.startsWith('arrow')&&inSpace){
      const delta={arrowleft:[-1,0],arrowright:[1,0],arrowup:[0,-1],arrowdown:[0,1]}[key];
      if(!delta)return;
      if(!event.repeat)remember(layout.snapshot());
      const step=event.shiftKey?10:1;
      layout.move({id:selected,pan:layout.boards.get(selected).position,x:0,y:0},
        {clientX:step*delta[0],clientY:step*delta[1]});
      update();
    }
    else return;
    event.preventDefault();event.stopPropagation();
  });
  dialog.addEventListener('keyup',event=>{if(event.key===' ')hold(false);});
  grid.addEventListener('focusin',event=>{
    if(!free||event.target===grid||drag)return;
    const card=event.target.closest('.board-card');
    if(!card)return;
    const id=card.querySelector('[data-document-id]').dataset.documentId;
    if(selected!==id)select(id);
    if(!event.target.matches(':focus-visible'))return;
    const rect=card.getBoundingClientRect(),area=grid.getBoundingClientRect();
    if(rect.right<area.left||rect.bottom<area.top||rect.left>area.right||rect.top>area.bottom){
      layout.fit(viewport(),id);update();
    }
  });
  mode(saved?.free===true,true);
}
