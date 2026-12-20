import {createContextActions} from './area-chrome.mjs';

// Keep the actual tools and their keyboard bindings. Only the front button of
// each family occupies a slot on the rail.
export function groupDrawingTools(groups,signal,onError){
  const menu=createContextActions('选择工具',onError);
  const updates=[];
  let timer,held;
  const cancel=()=>{clearTimeout(timer);};
  signal.addEventListener('abort',()=>{cancel();menu.dispose();},{once:true});
  for(const [key,items] of Object.entries(groups)){
    const storage='arachne-tool-group-'+key;
    let grouped=false;
    const show=(current,persist=true)=>{
      if(!grouped)return;
      for(const [node] of items)node.toggleAttribute('data-tool-hidden',node!==current);
      if(persist)try{localStorage.setItem(storage,String(items.findIndex(([node])=>node===current)));}catch{}
    };
    // Only adjacent visible siblings share a flyout. Keep saved indices
    // in the original family order, independent of the user's layout.
    const hint='，长按或右键切换工具';
    updates.push(collapse=>{
      const [a,b]=items.map(([node])=>node);
      grouped=collapse&&!a.parentElement.hidden&&(a.nextElementSibling===b||b.nextElementSibling===a);
      for(const [node] of items){
        if(grouped){
          node.dataset.toolGroup=key;
          node.setAttribute('aria-haspopup','menu');
          if(!node.title.endsWith(hint))node.title+=hint;
        }else{
          delete node.dataset.toolGroup;
          node.removeAttribute('aria-haspopup');
          node.removeAttribute('data-tool-hidden');
          if(node.title.endsWith(hint))node.title=node.title.slice(0,-hint.length);
        }
      }
      if(!grouped)return;
      let last;
      try{last=localStorage.getItem(storage);}catch{}
      const active=items.find(([node])=>node.getAttribute('aria-pressed')==='true');
      show(active?.[0]??items[last]?.[0]??(a.nextElementSibling===b?a:b),false);
    });
    const open=(button,event)=>{
      const rect=button.getBoundingClientRect();
      menu.open(event??{clientX:rect.right+4,clientY:rect.top},null,items.map(([node,icon])=>({
        icon,label:node.getAttribute('aria-label'),shortcut:node.getAttribute('aria-keyshortcuts'),
        enabled:!node.disabled,run:()=>node.click()
      })),{anchor:button});
    };
    const observer=new MutationObserver(entries=>{
      for(const {target} of entries)if(target.hasAttribute('data-tool-hidden')&&target.getAttribute('aria-pressed')==='true')show(target);
    });
    signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
    for(const [node] of items){
      observer.observe(node,{attributes:true,attributeFilter:['aria-pressed']});
      node.addEventListener('contextmenu',e=>{
        if(!grouped)return;
        e.preventDefault();e.stopPropagation();cancel();open(node,e);
      },{signal});
      node.addEventListener('keydown',e=>{
        if(!grouped)return;
        if(e.key==='ArrowRight'||e.key==='ArrowDown'){
          e.preventDefault();e.stopPropagation();open(node);
        }
      },{signal});
      node.addEventListener('pointerdown',e=>{
        cancel();held=null;
        if(grouped&&e.button===0)timer=setTimeout(()=>{held=node;open(node);},420);
      },{signal});
      for(const name of ['pointerup','pointercancel','pointerleave'])node.addEventListener(name,cancel,{signal});
      node.addEventListener('click',e=>{
        cancel();
        if(held===node&&e.detail>0){
          held=null;e.stopImmediatePropagation();e.preventDefault();
          // A release over the trigger can light-dismiss the popover on Chromium.
          if(!menu.isOpen())open(node);
          return;
        }
        show(node);
      },{capture:true,signal});
    }
  }
  return collapse=>{
    cancel();held=null;menu.close();
    for(const update of updates)update(collapse);
  };
}
