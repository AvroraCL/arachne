import {activeExtension} from './extension-center.mjs';
// Temporary paired view. No second renderer or independent project state.
import {createUVLookup} from './chromove-linked-paint.mjs';
import {decalMembers} from './chromove-decal-group.mjs';
import {transformDecals} from './surface-transform.mjs';
import {surfacePen} from './surface-pen.mjs';
import {showSeam} from './seam-inspection.mjs';
import {qualityPanel} from './surface-quality.mjs';

const ns='http://www.w3.org/2000/svg';
export function svg(parent,tag,attrs={}){
  const node=document.createElementNS(ns,tag);
  for(const [key,v] of Object.entries(attrs))node.setAttribute(key,v);
  parent.append(node);return node;
}
function overlay(parent){
  const node=svg(parent,'svg',{class:'surface-overlay'});
  return node;
}
function el(parent,tag,cls='',text=''){
  const node=document.createElement(tag);node.className=cls;node.textContent=text;
  parent.append(node);return node;
}
function dimensions(pane){
  const r=pane.canvas.getBoundingClientRect(),s=pane.host.getBoundingClientRect();
  return {x:r.left-s.left,y:r.top-s.top,w:r.width,h:r.height};
}
export function mountSurfaceTools({ctx,bridge,stage,view,viewport,frame,draw,signal,canStart,setMode}){
  const {project}=ctx;
  let session=null;
  const actions=[['transform','自由变换贴花','scale','Ctrl+T'],['master','替换高清原稿','image'],
    ['pen','跨缝钢笔','penPath'],['inspect','检查贴图','search']];
  const addons=[
    ['photo-studio','摄影棚与海报','renderCamera',()=>import('./chromove-studio.mjs')],
    ['art-ballot','AI 候选盲选','image',()=>import('./chromove-ballot.mjs')],
    ['wt-assist','战雷涂装助手','focus',()=>import('./wt-assist.mjs')],
    ['wt-protect','原始贴图保护','mask',()=>import('./wt-protect.mjs')],
    ['wt-skin','战雷涂装导出','download',()=>import('./chromove-skin.mjs')],
  ];
  function items(){
    const selected=bridge.layerSelection();
    return actions.map(([id,label,icon,shortcut])=>({label,icon,shortcut,
      enabled:!session&&canStart()&&(id!=='master'||selected.length===1)&&
        (id!=='transform'||selected.length>0),run:()=>start(id)})).concat(
        addons.filter(([id])=>activeExtension(id)).map(([id,label,icon,load])=>({
          label,icon,enabled:!session&&canStart(),async run(){
            const doc=project.document;
            if(bridge.materialStrokes.size&&!await bridge.materialStrokes.flush())throw Error('请先保存笔触');
            const plugin=await load();
            if(signal.aborted||!activeExtension(id)||project.document?.id!==doc.id||!canStart())return;
            return plugin.open({id,label,project,bridge,signal,
              locateSeam(issue,slotInfo){
                if(project.selectTextureSet(issue.slots[0],null,'content',slotInfo)===false)throw Error('请先完成当前操作');
                start('seam',issue);
              },
              sources:id==='wt-skin'||id==='wt-protect'?viewport.textureSources():undefined});
          }
        })));
  }
  function start(id,issue){
    if(session||!canStart())throw Error('请先结束当前操作，等待模型载入');
    const doc=project.document,origin=project.origin(),ids=bridge.layerSelection();
    const slot=doc.textureSetName;
    if(id==='master'){
      const target=doc.paint.layers.find(l=>l.id===ids[0]);
      if(ids.length!==1||target?.kind!=='decal'||target.text)throw Error('请选择一张图片贴花');
      const input=document.createElement('input');input.type='file';input.accept='image/png';
      input.onchange=()=>{
        if(input.files.length)void bridge.replaceDecalMaster(input.files[0],{...origin,textureSet:slot},
          {id:target.id,image:target.image}).catch(ctx.error);
      };
      input.click();return;
    }
    const members=id==='transform'?decalMembers(doc,ids):null;
    if(frame()?.request.inspectMask||frame()?.request.isolatedLayer)throw Error('请先退出蒙版或图层独显');
    const surface=viewport.paintSurface();
    setMode('view');
    const events=new AbortController(),opts={signal:events.signal};
    let lookup,tool,saving=false,dirty=false,raf=0,current=null;
    const pane=el(stage,'div','surface-uv');
    const canvas=el(pane,'canvas');
    const bar=el(stage,'div','surface-controls');
    const panel=el(pane,'div','surface-report');panel.hidden=true;
    const hint=el(stage,'output','surface-hint');
    const model={host:view,overlay:overlay(view),point:p=>viewport.screenPoint(p,false,true)};
    const uv={host:pane,canvas,overlay:overlay(pane),point:([u,v])=>{
      const {x,y,w,h}=dimensions(uv);return [x+u*w,y+v*h];
    }};
    const panes=[model,uv];
    stage.dataset.surfaceTool=id;
    const valid=()=>project.document?.id===origin.id&&project.document.revision===origin.revision&&project.document.textureSetName===slot;
    function refresh(){
      const next=frame();
      if(!next||next===current||next.request.inspectMask||next.request.isolatedLayer)return;
      current=next;
      draw(canvas,next,'color',true);
    }
    function render(){if(tool&&!events.signal.aborted)tool.draw();}
    function schedule(){
      if(!raf)raf=requestAnimationFrame(()=>{raf=0;render();});
    }
    function close(){
      if(events.signal.aborted)return;
      events.abort();cancelAnimationFrame(raf);observer.disconnect();
      session=null;delete stage.dataset.surfaceTool;
      pane.remove();model.overlay.remove();bar.remove();hint.remove();
      if(dirty)project.draft(null);
    }
    function update(ops){
      if(!valid())return close();
      dirty=!!ops;project.draft(ops);
    }
    async function save(){
      if(saving||!tool?.operations||!valid())return;
      try{
        if(bar.contains(document.activeElement))document.activeElement.blur();
        const ops=tool.operations();
        if(!ops?.length)return close();
        saving=true;bar.inert=true;hint.textContent='正在保存';
        const result=await project.commands(ops,origin);
        close();
        const added=result.paint.layers.find(l=>!doc.paint.layers.some(old=>old.id===l.id));
        if(added&&project.document?.id===origin.id)project.selectLayer(added.id);
      }catch(error){
        saving=false;bar.inert=false;
        if(!valid())close();else hint.textContent=error.message;
        ctx.error(error);
      }
    }
    function button(label,fn){
      const b=el(bar,'button','',label);b.type='button';b.onclick=fn;return b;
    }
    function input(label,type,value){
      const node=el(el(bar,'label','',label),'input');
      node.type=type;node.value=value;node.setAttribute('aria-label',label);return node;
    }
    const observer=new ResizeObserver(schedule);
    const getLookup=()=>lookup??=createUVLookup(surface.root,surface.material,surface.visible);
    const hit=([x,y])=>getLookup()(x,y,surface.visible,(p,n)=>({point:[p.x,-p.z,p.y],normal:[n.x,-n.z,n.y]}));
    const toUV=(frame,e)=>{
      if(frame===model){
        const p=viewport.pickTargetUV(e.clientX,e.clientY);
        return p?[p.u,p.v]:null;
      }
      const {left,top,width,height}=canvas.getBoundingClientRect();
      const u=(e.clientX-left)/width,v=(e.clientY-top)/height;
      return Math.min(u,v)>=0&&Math.max(u,v)<=1?[u,v]:null;
    };
    session={close,refresh,valid:()=>saving||valid(),cancel:()=>{if(!saving)close();}};
    try{
      const env={doc,ids,members,model,uv,panes,viewport,surface,hint,button,input,
        panel,toUV,hit,getLookup,render,update,signal:events.signal,svg,el};
      el(bar,'strong','',issue?'接缝定位':actions.find(a=>a[0]===id)[1]);
      tool=issue?showSeam(env,issue):({transform:transformDecals,pen:surfacePen,inspect:qualityPanel})[id](env);
      button(id==='inspect'||issue?'关闭':'取消',()=>{if(!saving)close();});
      if(tool.operations)button('应用',save).className='primary';
      for(const f of panes){
        observer.observe(f.host);
        const layer=f.overlay;
        let drag;
        layer.addEventListener('pointerdown',e=>{
          if(saving||e.button!==0||drag)return;
          e.stopPropagation();e.preventDefault();
          drag=tool.begin?.(f,e);
          if(drag){drag.id=e.pointerId;layer.setPointerCapture(e.pointerId);}
        },opts);
        layer.addEventListener('pointermove',e=>{
          if(!saving&&drag?.id===e.pointerId)drag.move(e);
        },opts);
        const end=e=>{
          if(drag?.id!==e.pointerId)return;
          const old=drag;drag=null;
          if(e.type!=='pointerup')old.cancel?.();
          old.end?.();render();
        };
        for(const type of ['pointerup','pointercancel','lostpointercapture'])layer.addEventListener(type,end,opts);
      }
      let zoom=1,pan=[0,0],nav;
      const layout=()=>{canvas.style.transform='translate('+pan[0]+'px,'+pan[1]+'px) scale('+zoom+')';render();};
      if(issue){
        const points=issue.edges.flatMap(([x,y,u,v])=>[[x,y],[u,v]]);
        const span=k=>{const a=points.map(p=>p[k]);return [Math.min(...a),Math.max(...a)];};
        const [[l,r],[t,b]]=[span(0),span(1)];
        zoom=Math.min(20,.8/Math.max(r-l,b-t));
        pan=[(.5-(l+r)/2)*canvas.clientWidth*zoom,(.5-(t+b)/2)*canvas.clientHeight*zoom];
        layout();
      }
      pane.addEventListener('wheel',e=>{
        if(panel.contains(e.target))return;
        e.preventDefault();e.stopPropagation();
        const rect=pane.getBoundingClientRect(),point=[e.clientX-rect.left,e.clientY-rect.top],next=Math.max(.2,Math.min(20,zoom*Math.exp(-e.deltaY*.002)));
        pan=pan.map((p,i)=>p+(point[i]-[rect.width,rect.height][i]/2-p)*(1-next/zoom));
        zoom=next;layout();
      },{...opts,passive:false});
      pane.addEventListener('pointerdown',e=>{
        if(e.button===1){e.preventDefault();nav=[e.clientX-pan[0],e.clientY-pan[1]];pane.setPointerCapture(e.pointerId);}
      },opts);
      pane.addEventListener('pointermove',e=>{if(nav){pan=[e.clientX-nav[0],e.clientY-nav[1]];layout();}},opts);
      pane.addEventListener('lostpointercapture',()=>{nav=null;},opts);
      view.addEventListener('viewport-camera',schedule,opts);
      window.addEventListener('keydown',e=>{
        if(document.querySelector('dialog[open]')||saving)return;
        if(e.key==='Escape')close();
        else if(e.key==='Enter'&&tool.operations)void save();
        else if(e.target.closest?.('input,textarea,[contenteditable]')||!tool.key?.(e))return;
        e.preventDefault();e.stopImmediatePropagation();
      },{...opts,capture:true});
      refresh();schedule();
    }catch(err){close();throw err;}
  }
  window.addEventListener('keydown',e=>{
    if(session||!(e.ctrlKey||e.metaKey)||e.altKey||e.shiftKey||e.key.toLowerCase()!=='t'||
      !stage.getClientRects().length||!canStart()||document.querySelector('dialog[open]')||
      e.target.closest?.('input,textarea,[contenteditable]'))return;
    if(!stage.matches(':hover')&&!stage.contains(document.activeElement)&&
        document.querySelectorAll('.editor-viewport-stage').length>1)return;
    e.preventDefault();e.stopImmediatePropagation();
    try{start('transform');}catch(error){ctx.error(error);}
  },{signal,capture:true});
  signal.addEventListener('abort',()=>session?.close(),{once:true});
  return {items,active:()=>!!session,close:()=>session?.cancel(),refresh:()=>session?.refresh(),
    sync(){if(session&&!session.valid())session.close();}};
}
