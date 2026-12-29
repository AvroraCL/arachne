// Object and Edit mode share tools; the selection operation strip belongs to Box Select.
import {workspaceIcons} from './workspace-icons.mjs';

const tools=[
  ['select','框选工具','boxTool'],['cursor','游标工具','pivot'],
  ['translate','移动工具','move'],['rotate','旋转工具','rotate'],['scale','缩放工具','scale'],
  ['annotate','视口标注','pen'],['measure','测量距离','ruler'],
];
const editMeshTools=[
  ['extrude','挤出 · E','extrude','选择开放边或面后挤出'],
  ['inset','内插面 · I','inset','点击切换到面选择，选中面后即可内插'],
  ['bevel','边倒角 · Ctrl+B','bevel','选择面、边或相连的顶点后倒角，滚轮调整段数'],
  ['loop','环切并滑移 · Ctrl+R','loop','悬停预览，滚轮调整切割次数，单击后滑移'],
  ['weld','按距离合并顶点','vertex','M · 按距离合并所选元素的顶点，各物体独立处理'],
];
const operations=[
  ['replace','替换选择','boxReplace'],['extend','添加到选择','boxExtend'],
  ['subtract','从选择中减去','boxSubtract'],['toggle','切换框内选择','boxToggle'],
  ['intersect','与选择相交','boxIntersect']
];
export function createModelToolbar(chooseTool,chooseOperation,runMeshTool){
  function group(label,items,choose){
    const bar=document.createElement('div');
    bar.setAttribute('role','toolbar');bar.setAttribute('aria-label',label);
    for(const [value,name,icon] of items){
      const button=document.createElement('button');
      button.type='button';button.dataset.value=value;button.title=name;
      button.setAttribute('aria-label',name);button.innerHTML=workspaceIcons[icon];
      button.onclick=()=>choose(value);bar.append(button);
    }
    return bar;
  }
  const rail=group('建模工具',tools,chooseTool),options=group('框选方式',operations,chooseOperation);
  rail.className='model-tool-rail';options.className='model-selection-options';
  const editGroup=document.createElement('div');
  editGroup.className='model-edit-tools';editGroup.hidden=true;
  editGroup.setAttribute('role','group');editGroup.setAttribute('aria-label','编辑模式建模工具');
  for(const [value,name,icon,hint] of editMeshTools){
    const button=document.createElement('button');
    button.type='button';button.dataset.meshTool=value;button.dataset.baseTitle=name;button.dataset.hint=hint;
    button.title=name;button.setAttribute('aria-label',name);button.innerHTML=workspaceIcons[icon];
    button.onclick=()=>runMeshTool?.(value);
    editGroup.append(button);
  }
  rail.append(editGroup);
  function sync(tool,operation,enabled,editState){
    for(const button of rail.children){
      if(button===editGroup)continue;
      button.disabled=!enabled;button.setAttribute('aria-pressed',String(button.dataset.value===tool));
    }
    for(const button of options.children){
      button.disabled=!enabled;button.setAttribute('aria-pressed',String(button.dataset.value===operation));
    }
    const showEdit=Boolean(editState?.visible);
    editGroup.hidden=!showEdit;
    if(showEdit){
      for(const button of editGroup.children){
        const canRun=enabled&&Boolean(editState.available?.(button.dataset.meshTool));
        button.disabled=!enabled;
        button.dataset.ready=String(canRun);
        button.title=canRun?button.dataset.baseTitle:`${button.dataset.baseTitle}（${button.dataset.hint}）`;
      }
    }
  }
  return {rail,options,sync};
}

// Viewport inspection marks are local to this view. Store their anchors in model space
// so orbiting and zooming do not move the marks off the sampled surfaces.
export function createViewMarks(host,viewport,activeTool,signal){
  const ns='http://www.w3.org/2000/svg';
  const overlay=document.createElementNS(ns,'svg'),marks=[];
  overlay.classList.add('model-view-marks');overlay.setAttribute('aria-hidden','true');host.append(overlay);
  let pending=null;
  function render(){
    for(const mark of marks){
      const screen=mark.points.map(p=>viewport.screenPoint(p));
      let path='',start=true;
      for(const point of screen){
        if(point){path+=(start?'M':'L')+point.join(' ');start=false;}
        else start=true;
      }
      mark.line.setAttribute('d',path);
      if(!mark.label)continue;
      const [a,b]=screen;
      if(!a||!b){mark.label.textContent='';continue;}
      const d=Math.hypot(...mark.points[1].map((v,i)=>v-mark.points[0][i]));
      mark.label.textContent=Number(d.toPrecision(4))+' 场景单位';
      mark.label.setAttribute('x',(a[0]+b[0])/2);mark.label.setAttribute('y',(a[1]+b[1])/2-6);
    }
  }
  function remove(mark){mark.line.remove();mark.label?.remove();marks.splice(marks.indexOf(mark),1);}
  function finish(cancelled){
    if(!pending)return false;
    const {id,mark}=pending;pending=null;
    if(cancelled||mark.points.length<2)remove(mark);
    if(host.hasPointerCapture(id))host.releasePointerCapture(id);
    return true;
  }
  function update(e){
    if(pending?.id!==e.pointerId)return;
    const {mark}=pending;
    if(Math.hypot(e.clientX-pending.x,e.clientY-pending.y)<2)return;
    const p=viewport.cursorPointAt(e.clientX,e.clientY);if(!p)return;
    pending.x=e.clientX;pending.y=e.clientY;
    if(mark.kind==='measure')mark.points[1]=p;else mark.points.push(p);
    render();
  }
  const options={capture:true,signal};
  host.addEventListener('pointerdown',e=>{
    const kind=activeTool();
    if(!['measure','annotate'].includes(kind)||!e.isPrimary||e.button!==0||e.altKey||e.target.tagName!=='CANVAS'||pending)return;
    const p=viewport.cursorPointAt(e.clientX,e.clientY);if(!p)return;
    e.preventDefault();e.stopImmediatePropagation();e.target.focus({preventScroll:true});
    const line=document.createElementNS(ns,'path'),mark={kind,line,points:[p]};
    line.dataset.kind=kind;overlay.append(line);
    if(kind==='measure'){mark.label=document.createElementNS(ns,'text');overlay.append(mark.label);}
    marks.push(mark);pending={id:e.pointerId,mark,x:e.clientX,y:e.clientY};host.setPointerCapture(e.pointerId);
  },options);
  host.addEventListener('pointermove',e=>{if(pending?.id===e.pointerId){e.stopImmediatePropagation();update(e);}},options);
  for(const type of ['pointerup','pointercancel','lostpointercapture'])host.addEventListener(type,e=>{
    if(pending?.id!==e.pointerId)return;
    e.stopImmediatePropagation();if(type==='pointerup')update(e);finish(type!=='pointerup');
  },options);
  window.addEventListener('blur',()=>finish(true),{signal});
  return {render,cancel:()=>finish(true),clear(kind){finish(true);for(const mark of [...marks])if(!kind||mark.kind===kind)remove(mark);}};
}

// Snap to complete columns, keeping the requested layout when a split area
// temporarily gets too narrow. Only the area layout is persisted.
export function mountModelRail(stage,rail,initial,signal,onChange){
  const dock=document.createElement('div'),grip=document.createElement('div');
  dock.className='model-tool-dock';grip.className='model-tool-resize';
  grip.tabIndex=0;grip.setAttribute('role','separator');grip.setAttribute('aria-orientation','vertical');
  grip.setAttribute('aria-label','调整建模工具栏宽度');grip.title='拖动调整工具栏宽度，双击恢复单列';
  grip.setAttribute('aria-valuemin','1');grip.setAttribute('aria-valuemax','3');
  dock.append(rail,grip);stage.append(dock);
  for(const button of rail.querySelectorAll('button')){
    button.dataset.label=button.getAttribute('aria-label').split(' · ')[0].replace(/工具$/,'');
  }
  const widths=[34,69,148];
  let preferred=[0,1,2].includes(initial)?initial:0,layout,drag,limit=2;
  function show(value){
    layout=Math.min(value,limit);
    stage.style.setProperty('--model-rail-width',widths[layout]+'px');
    dock.dataset.layout=['single','double','labels'][layout];
    grip.setAttribute('aria-valuenow',String(layout+1));
    grip.setAttribute('aria-valuetext',['单列','双列','图标和名称'][layout]);
  }
  show(preferred);
  const observer=new ResizeObserver(([entry])=>{
    const width=entry.contentRect.width;
    limit=width>=350?2:width>=230?1:0;
    grip.setAttribute('aria-valuemax',String(limit+1));
    show(drag?layout:preferred);
  });
  observer.observe(stage);
  signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  function commit(value){
    show(value);
    if(preferred!==layout){preferred=layout;onChange();}
  }
  function finish(cancel){
    if(!drag)return;
    const {id,start}=drag;drag=null;
    if(grip.hasPointerCapture(id))grip.releasePointerCapture(id);
    if(cancel||start===layout)show(preferred);else commit(layout);
  }
  grip.onpointerdown=e=>{
    if(e.button!==0||drag)return;
    e.preventDefault();e.stopPropagation();
    drag={id:e.pointerId,x:e.clientX,start:layout};grip.setPointerCapture(e.pointerId);
  };
  grip.onpointermove=e=>{
    if(drag?.id!==e.pointerId)return;
    const width=widths[drag.start]+e.clientX-drag.x;
    show(width<52?0:width<108?1:2);
  };
  grip.onpointerup=e=>{if(drag?.id===e.pointerId)finish(false);};
  grip.onpointercancel=grip.onlostpointercapture=e=>{if(drag?.id===e.pointerId)finish(true);};
  grip.ondblclick=()=>commit(0);
  window.addEventListener('blur',()=>finish(true),{signal});
  window.addEventListener('keydown',e=>{
    if(!drag||e.key!=='Escape')return;
    e.preventDefault();e.stopImmediatePropagation();finish(true);
  },{signal,capture:true});
  grip.onkeydown=e=>{
    const next={ArrowLeft:layout-1,ArrowRight:layout+1,Home:0,End:limit}[e.key];
    if(!Number.isInteger(next))return;
    e.preventDefault();e.stopPropagation();commit(Math.max(0,next));
  };
  return {dock,read:()=>preferred};
}
