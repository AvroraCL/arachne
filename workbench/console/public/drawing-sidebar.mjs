import {chromeButton} from './area-chrome.mjs';
import {editorNames,leaves} from './workspace-state.mjs';

// The rail is local window chrome. Keep the layout tree, divider ratios and
// mounted editor instances intact while the drawing canvas uses the extra space.
const key='arachne-drawing-sidebar-folded-v1';
const remember=value=>{try{localStorage.setItem(key,value?'1':'0');}catch{}};

export function drawingSidebar({tree,split,views,allowed,changed}){
  if(tree.axis!=='x')return;
  const panels=leaves(tree.second);
  if(!panels.every(a=>['imageLayers','imageProperties'].includes(a.editor)))return;
  const canvas=leaves(tree.first).find(a=>a.editor==='image');
  if(!canvas)return;
  const side=split.children[2],rail=document.createElement('div'),buttons=new Map();
  rail.className='drawing-side-rail';
  rail.setAttribute('role','group');rail.setAttribute('aria-label','绘制侧栏');
  const button=(icon,label,run)=>{
    const b=chromeButton(document.createElement('button'),icon,label);
    b.type='button';b.onclick=run;return b;
  };
  let folded=false,open=null;
  try{folded=localStorage.getItem(key)==='1';}catch{}
  const fold=button('foldRight','收起右侧面板',()=>toggle(true));
  const expand=button('expandRight','展开右侧面板',()=>toggle(true));
  for(const control of [fold,expand]){
    control.title+='（画布中 Shift+Tab）';
    control.setAttribute('aria-keyshortcuts','Shift+Tab');
  }
  const first=views.get(panels[0].id);
  first.section.querySelector('.area-header>.area-menu').before(fold);
  fold.classList.add('drawing-side-fold');
  rail.append(expand);
  for(const {id,editor} of panels){
    const b=button(editor,'临时显示'+editorNames[editor],()=>peek(open===id?null:id));
    buttons.set(id,b);rail.append(b);
  }
  const dock=views.get(canvas.id).instance.drawingDock;
  split.append(rail);
  function paint(){
    split.toggleAttribute('data-side-folded',folded);
    rail.hidden=!folded;fold.hidden=folded;
    dock?.connectRail(folded?rail:null,()=>{
      if(open)peek(null);
      return !open;
    });
    if(open)dock?.dismiss();
    if(folded)split.style.setProperty('--side-fraction',1-Number(split.style.getPropertyValue('--area-ratio')));
    for(const [id,b] of buttons){
      b.setAttribute('aria-expanded',String(open===id));
      const section=views.get(id).section;
      section.toggleAttribute('data-side-open',open===id);
      section.inert=folded&&open!==id;
    }
  }
  function toggle(focus){
    if(!allowed())return;
    const preserve=views.get(canvas.id).instance.preserveDrawingZoom?.();
    folded=!folded;open=null;
    paint();preserve?.();remember(folded);changed(canvas.id);
    if(focus)(folded?expand:fold).focus({preventScroll:true});
  }
  function peek(id){
    if(!folded||!allowed())return;
    open=id;paint();changed(id??canvas.id);
  }
  function dismiss(event){
    if(open&&!side.contains(event.target)&&!rail.contains(event.target))peek(null);
  }
  split.addEventListener('pointerdown',dismiss,true);
  paint();
  return {
    hidden:id=>folded&&buttons.has(id)&&open!==id,
    reveal(id){if(folded&&buttons.has(id))peek(id);},
    handleKey(event){
      if(event.metaKey||event.ctrlKey||event.altKey||event.defaultPrevented||
         document.querySelector('dialog[open],.custom-select-menu,:popover-open:not(.paint-tooltip)'))return false;
      if(event.key==='Escape'&&!event.shiftKey&&!event.target.closest?.('input,textarea,select,[contenteditable]')){
        if(!open)return dock?.dismiss()??false;
        const previous=open;
        peek(null);
        if(open)return false;
        buttons.get(previous).focus({preventScroll:true});
        return true;
      }
      if(event.key==='Tab'&&event.shiftKey&&event.target.matches?.('canvas')&&views.get(canvas.id).section.contains(event.target)){
        if(!event.repeat)toggle(false);
        return true;
      }
      return false;
    },
    dispose(){
      split.removeEventListener('pointerdown',dismiss,true);
      dock?.connectRail(null);
      fold.remove();rail.remove();
      for(const id of buttons.keys()){
        const section=views.get(id)?.section;
        if(section){section.inert=false;section.removeAttribute('data-side-open');}
      }
    }
  };
}

export function resetDrawingSidebar(){remember(false);}
