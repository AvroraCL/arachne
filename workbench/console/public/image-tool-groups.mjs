import {createContextActions} from './area-chrome.mjs';

// Keep the actual tools and their keyboard bindings. Only the front button of
// each family occupies a slot on the rail.
export function groupDrawingTools(groups,signal,onError){
  const menu=createContextActions('选择工具',onError);
  let timer,held;
  const cancel=()=>{clearTimeout(timer);};
  signal.addEventListener('abort',()=>{cancel();menu.dispose();},{once:true});
  for(const [key,items] of Object.entries(groups)){
    const storage='arachne-tool-group-'+key;
    const show=(current,persist=true)=>{
      for(const [node] of items)node.toggleAttribute('data-tool-hidden',node!==current);
      if(persist)try{localStorage.setItem(storage,String(items.findIndex(([node])=>node===current)));}catch{}
    };
    let last=0;
    try{last=Number(localStorage.getItem(storage));}catch{}
    show((items[last]??items[0])[0],false);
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
      node.dataset.toolGroup=key;
      node.setAttribute('aria-haspopup','menu');
      node.title+='，长按或右键切换工具';
      observer.observe(node,{attributes:true,attributeFilter:['aria-pressed']});
      node.addEventListener('contextmenu',e=>{
        e.preventDefault();e.stopPropagation();cancel();open(node,e);
      },{signal});
      node.addEventListener('keydown',e=>{
        if(e.key==='ArrowRight'||e.key==='ArrowDown'){
          e.preventDefault();e.stopPropagation();open(node);
        }
      },{signal});
      node.addEventListener('pointerdown',e=>{
        cancel();held=null;
        if(e.button===0)timer=setTimeout(()=>{held=node;open(node);},420);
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
}
