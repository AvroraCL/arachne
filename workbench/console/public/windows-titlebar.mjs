const openMenu=window.arachneDesktop?.openTitleMenu;
if(openMenu){
  document.documentElement.dataset.windowsTitlebar='';
  const overlay=navigator.windowControlsOverlay;
  function fitCaption(){
    const rect=overlay?.getTitlebarAreaRect();
    document.documentElement.style.setProperty('--caption-available',overlay?.visible&&rect.width>0?rect.right+'px':'100vw');
  }
  fitCaption();overlay?.addEventListener('geometrychange',fitCaption);
  const title=document.querySelector('.window-project-title');
  const nav=document.querySelector('.app-menus'),menus=[...nav.querySelectorAll(':scope > details > summary')];
  let sequence=0,actions=[];
  title.hidden=false;
  const update=()=>{title.textContent=document.title;};
  update();new MutationObserver(update).observe(document.querySelector('title'),{childList:true,subtree:true,characterData:true});

  // Take a fresh snapshot so disabled commands, checkboxes and import formats match the active workspace.
  function entries(content){
    return [...content.children].flatMap(el=>{
      if(el.hidden||getComputedStyle(el).display==='none')return [];
      if(el.tagName==='HR')return [{separator:true}];
      if(el.classList.contains('paint-menu-branch')){
        const trigger=el.querySelector('button');
        return [{id:trigger.id,label:trigger.textContent.trim(),enabled:!trigger.disabled,children:entries(el.querySelector('.paint-menu-content'))}];
      }
      if(!el.matches('button,a,label'))return [];
      const control=el.querySelector('input')??el,copy=el.cloneNode(true);
      copy.querySelectorAll('kbd,svg,input').forEach(child=>child.remove());
      const accelerator=el.querySelector('kbd')?.dataset.shortcut?.replace('Mod','CmdOrCtrl');
      return [{id:el.id,index:actions.push(control)-1,label:copy.textContent.trim(),accelerator,
        enabled:!control.disabled&&(!el.matches('a')||el.hasAttribute('href')),
        ...(control.type==='checkbox'?{checked:control.checked}:{})}];
    });
  }
  window.arachneTitleSelection=(token,i)=>{
    if(token===sequence&&actions[i]?.isConnected&&!actions[i].disabled)actions[i].click();
  };
  async function show(summary){
    if(document.querySelector('dialog[open]'))return;
    if(summary.parentElement.open){summary.parentElement.open=false;return;}
    const token=++sequence;actions=[];
    const rect=summary.getBoundingClientRect();
    summary.setAttribute('aria-expanded','true');
    try{await openMenu(summary.textContent.trim(),entries(summary.nextElementSibling),rect.left,rect.bottom,token);}
    catch{summary.parentElement.open=true;}
    finally{summary.setAttribute('aria-expanded',String(summary.parentElement.open));}
  }
  menus.forEach((summary,i)=>{
    summary.setAttribute('aria-haspopup','menu');summary.setAttribute('aria-expanded','false');
    summary.addEventListener('mousedown',e=>e.preventDefault());
    summary.addEventListener('click',e=>{e.preventDefault();void show(summary);});
    summary.addEventListener('keydown',e=>{
      if(e.key==='ArrowDown'){e.preventDefault();void show(summary);}
      if(['ArrowLeft','ArrowRight'].includes(e.key)){
        e.preventDefault();menus[(i+menus.length+(e.key==='ArrowLeft'?-1:1))%menus.length].focus();
      }
    });
  });
  document.addEventListener('keydown',e=>{
    if(e.key==='F10'&&!e.shiftKey&&!document.querySelector('dialog[open]')){e.preventDefault();menus[0].focus();}
  });
}
