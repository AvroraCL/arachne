import {workspaceIcons} from './workspace-icons.mjs';
import {menuFocusIndex} from './uv-selection-geometry.mjs';

// Area chrome stays outside the scrolling fields, including shadow-DOM editors.
export function propertyRail(ctx,domain,sections,visit,extraClass='',asTabs=false){
  const root=document.createElement('div'),bar=document.createElement('div');
  const main=document.createElement('div'),caption=document.createElement('span');
  root.className='property-editor';
  main.className='property-editor-main';
  bar.className=('property-editor-rail inspector-tabs '+extraClass).trim();
  bar.setAttribute('role',asTabs?'tablist':'toolbar');
  bar.setAttribute('aria-label',domain+'属性类别');
  bar.setAttribute('aria-orientation','vertical');
  caption.className='property-editor-context-name';
  ctx.tools.prepend(caption);
  root.append(bar,main);ctx.host.append(root);
  const buttons=sections.map(([key,label,icon])=>{
    const b=document.createElement('button');
    b.type='button';b.className='property-editor-tab';b.dataset.tab=key;
    if(asTabs)b.setAttribute('role','tab');
    b.title=label;b.setAttribute('aria-label',asTabs||domain===label?label:domain+' '+label);
    b.innerHTML=workspaceIcons[icon];b.onclick=()=>visit(key);bar.append(b);
    return b;
  });
  bar.addEventListener('keydown',event=>{
    if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
    const enabled=buttons.filter(b=>!b.disabled),index=enabled.indexOf(event.target);
    if(index<0)return;
    event.preventDefault();event.stopPropagation();
    const next=enabled[menuFocusIndex(enabled.length,index,event.key,true)];
    if(next!==event.target)next.click();
    next.focus();
  });
  let selected;
  function reveal(){
    if(!selected||!bar.clientHeight)return;
    const top=selected.offsetTop,bottom=top+selected.offsetHeight;
    if(top<bar.scrollTop)bar.scrollTop=top;
    else if(bottom>bar.scrollTop+bar.clientHeight)bar.scrollTop=bottom-bar.clientHeight;
  }
  const resize=new ResizeObserver(reveal);
  resize.observe(bar);
  function select(key,available){
    bar.hidden=caption.hidden=!!available&&available.size<2;
    buttons.forEach((b,i)=>{
      const active=b.dataset.tab===key;
      b.disabled=!!available&&!available.has(b.dataset.tab);
      b.setAttribute(asTabs?'aria-selected':'aria-pressed',active);b.tabIndex=active?0:-1;
      if(active&&selected!==b){
        selected=b;caption.textContent=sections[i][1];reveal();
      }
    });
  }
  return {main,bar,select,dispose(){resize.disconnect();caption.remove();root.remove();}};
}

// Both the primary shelf and split/film shelves use the same area state keys.
export function libraryRail(ctx,choose,film=false){
  const sections=[
    ['materials','材质','material'],['brushes','笔刷','brush'],['assets','图片','image'],
    ['smartMaterials','智能材质','fillLayer'],['smartMasks','智能蒙版','mask']
  ];
  if(film)sections.unshift(['plates','合成素材','composite']);
  const rail=propertyRail(ctx,'资源库',sections,key=>{
    const scope=key==='plates'?'project':['smartMaterials','smartMasks'].includes(key)?'personal':null;
    choose(key,scope);
  },'library-rail',true);
  for(const b of rail.bar.children){
    b.dataset.library=b.dataset.tab==='assets'?'images':b.dataset.tab;
    b.dataset.flow='library.tab.'+b.dataset.tab;
  }
  return rail;
}

// Keep the layer overview intact for existing workflows. Focused views reuse
// its live controls, their validation, and their own hidden/disabled states.
export function layerRail(ctx,domain,sections,body){
  let current='layer',available=new Set();
  const rail=propertyRail(ctx,domain,sections,key=>display(key,true));
  function display(key,clicked=false){
    const changed=current!==key;
    current=key;
    rail.select(key,available);
    for(const child of body.children){
      const group=child.dataset.inspectorGroup;
      const show=key==='layer'?!child.hasAttribute('data-inspector-only'):group===key||child.hasAttribute('data-inspector-common');
      child.toggleAttribute('data-inspector-hidden',!show);
      if(clicked&&key!=='layer'&&group===key&&child.matches('details'))child.open=true;
    }
    if(changed||clicked)body.scrollTop=0;
  }
  function sync(preferred=current){
    available=new Set(['layer']);
    for(const child of body.children){
      if(child.dataset.inspectorGroup)available.add(child.dataset.inspectorGroup);
    }
    display(available.has(preferred)?preferred:'layer');
  }
  return {...rail,sync};
}
