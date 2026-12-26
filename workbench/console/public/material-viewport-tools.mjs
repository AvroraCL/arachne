import * as THREE from 'three';
import {TransformControls} from 'three/addons/controls/TransformControls.js';
import {worldAxes} from './paint-model-transform.mjs';
import {componentTool} from './material-components.mjs';
import {preflightTool} from './material-preflight-tool.mjs';

let dismiss;
const limit=(n,min,max)=>Math.max(min,Math.min(max,n));
function node(parent,tag,text=''){
  const el=document.createElement(tag);
  el.textContent=text;parent.append(el);return el;
}
function button(parent,text,click){
  const el=node(parent,'button',text);
  el.type='button';el.onclick=click;return el;
}
function input(parent,type,label,value){
  const el=node(parent,'input');
  el.type=type;el.title=label;el.setAttribute('aria-label',label);el.value=value;return el;
}

// One preview transaction per visit. Only Apply creates an undo entry.
export function openMaterialTool({kind,view,layer,prop,index,preview,commit,valid,project,blocked}){
  dismiss?.();
  const {host,canvas}=view;
  const abort=new AbortController();
  const listen=(type,fn)=>window.addEventListener(type,fn,{capture:true,signal:abort.signal});
  const root=node(host,'div');root.className='material-tool';
  const bar=node(root,'div');bar.className='material-tool-bar';
  node(bar,'strong',{geometry:'几何蒙版',components:'连通块保护',preflight:layer.projector?'投影预检':'覆盖预检',projection:'填充投影',paint:prop==='maskEffects'?'绘制灰度':'绘制颜色'}[kind]);
  const tools=node(bar,'div'),status=node(bar,'output');
  let pending,timer,frame,pointer,tool;
  function update(patch){
    pending=patch;
    timer??=setTimeout(()=>{
      timer=null;
      if(valid())preview(structuredClone(pending));
    },75);
  }
  function close(save=false){
    if(abort.signal.aborted)return;
    if(save&&tool?.prepare&&valid()){
      try{pending=tool.prepare();}catch(error){status.value=error.message;return;}
      if(!pending)return;
    }
    abort.abort();dismiss=null;clearTimeout(timer);cancelAnimationFrame(frame);
    if(pointer!=null&&canvas.hasPointerCapture(pointer))canvas.releasePointerCapture(pointer);
    tool?.dispose?.();root.remove();
    if(pending&&!tool?.prepare)preview(null);
    if(save&&pending&&valid())commit(pending);
  }
  dismiss=()=>close();
  button(bar,'取消',dismiss);
  const apply=button(bar,'应用',()=>close(true));apply.className='material-tool-apply';
  const options={view,layer,prop,index,root,tools,status,update,apply,project,blocked,signal:abort.signal};
  try{
    tool={geometry:geometryTool,components:componentTool,preflight:preflightTool,paint:paintTool,projection:projectionTool}[kind](options);
  }catch(error){close();throw error;}
  function tick(){
    if(!valid()||!host.isConnected||!canvas.clientWidth||!canvas.clientHeight)return close();
    tool.tick?.();frame=requestAnimationFrame(tick);
  }
  const stop=e=>{e.preventDefault();e.stopImmediatePropagation();};
  listen('keydown',e=>{
    if(e.key==='Escape'){stop(e);close();}
    else if(e.key==='Enter'&&!e.isComposing&&!e.target.closest('button')){stop(e);if(!e.repeat&&kind!=='preflight')close(true);}
  });
  listen('pointerdown',e=>{
    if(pointer!=null||e.button!==0||!(e.target===canvas||e.target.closest('.material-tool-handle')?.parentNode===root))return;
    stop(e);pointer=e.pointerId;canvas.setPointerCapture(pointer);tool.down(e);
  });
  listen('pointermove',e=>{
    if(e.pointerId===pointer){stop(e);tool.move?.(e);}
    else if(e.target===canvas&&e.buttons===0)tool.hover?.(e);
  });
  listen('pointerup',e=>{
    if(e.pointerId!==pointer)return;
    stop(e);pointer=null;tool.up?.(e);
  });
  listen('pointercancel',e=>{if(e.pointerId===pointer)close();});
  canvas.focus({preventScroll:true});tick();
}

function geometryTool({view,layer,root,tools,status,update}){
  const {objects}=view;
  if(!objects.size)throw Error('当前材质没有可选部件');
  const selected=new Set(layer.geometryMask?.objects??[]);
  const mode=node(tools,'select');mode.setAttribute('aria-label','几何蒙版范围');
  mode.add(new Option('仅包含所选','include'));mode.add(new Option('排除所选','exclude'));
  mode.value=layer.geometryMask?.exclude?'exclude':'include';
  const panel=node(root,'div');panel.className='material-tool-objects';
  const search=input(panel,'search','搜索部件','');search.placeholder='搜索部件';
  const list=node(panel,'div'),entries=new Map();
  function show(){
    for(const [id,box] of entries)box.checked=selected.has(id);
    status.value='已选 '+selected.size;
  }
  function change(){
    show();
    update({geometryMask:{enabled:true,exclude:mode.value==='exclude',objects:[...selected]}});
  }
  function toggle(id){
    if(!objects.has(id)){status.value='请点选当前材质的部件';return;}
    if(!selected.delete(id))selected.add(id);
    change();
  }
  for(const [id,name] of objects){
    const row=node(list,'label'),box=input(row,'checkbox',name,id);
    entries.set(id,box);box.onchange=()=>toggle(id);node(row,'span',name);
  }
  search.oninput=()=>{
    const query=search.value.trim().toLowerCase();
    for(const [id,box] of entries)box.parentNode.hidden=!objects.get(id).toLowerCase().includes(query);
  };
  mode.onchange=change;
  button(tools,'全选',()=>{for(const [id,box] of entries)if(!box.parentNode.hidden)selected.add(id);change();});
  button(tools,'清空',()=>{selected.clear();change();});
  show();
  return {down:e=>toggle(view.pick(e.clientX,e.clientY)?.objectId)};
}

function paintTool({view,layer,prop,index,tools,status,update}){
  const color=prop==='layerEffects',stack=layer[prop],effect=stack[index];
  let brushes=effect.brushes.slice(),stroke,previous,erase=false;
  let total=brushes.reduce((n,b)=>n+b.points.length,0);
  const ink=input(tools,color?'color':'range',color?'笔刷颜色':'笔刷灰度',color?'#ff8030':'100');
  if(!color)ink.oninput=()=>status.value='灰度 '+ink.value+'%';
  node(tools,'span','半径');
  const radius=input(tools,'number','笔刷半径（4K 像素）','32');
  Object.assign(radius,{min:1,max:1024});node(tools,'span','px');
  const rubber=button(tools,'橡皮擦',()=>{erase=!erase;rubber.setAttribute('aria-pressed',String(erase));});
  const undo=button(tools,'撤销一笔',()=>{if(brushes.length){total-=brushes.pop().points.length;refresh();}});
  undo.disabled=!brushes.length;
  status.value=brushes.length+' 笔';
  function refresh(){
    status.value=brushes.length+' 笔';undo.disabled=!brushes.length;
    update({[prop]:stack.with(index,{...effect,brushes})});
  }
  function sample(x,y){
    const hit=view.pick(x,y);
    if(!hit||![hit.u,hit.v].every(t=>t>=0&&t<=1)){previous=null;return;}
    if(total>=65536||(!stroke&&brushes.length>=1024)){status.value='已达上限，请新建绘制效果';return;}
    if(!stroke){
      stroke={color:color?ink.value:'#ffffff',value:color?1:ink.valueAsNumber/100,opacity:1,erase,
        radius:limit(radius.valueAsNumber||1,1,1024)/4096,points:[]};
      brushes.push(stroke);
    }
    const {u,v}=hit;
    // Do not join dabs across UV seams or silhouettes.
    const d=previous?Math.hypot(u-previous.u,v-previous.v):Infinity;
    const count=previous?.objectId===hit.objectId&&d<.03?Math.min(64,Math.max(1,Math.ceil(d/stroke.radius*2))):1;
    for(let i=1;i<count&&total<65535;i++,total++){
      stroke.points.push([previous.u+(u-previous.u)*i/count,previous.v+(v-previous.v)*i/count]);
    }
    stroke.points.push([u,v]);total++;previous=hit;
  }
  let x,y;
  return {
    down(e){
      stroke=previous=null;x=e.clientX;y=e.clientY;
      sample(x,y);
      if(stroke)refresh();else if(!status.value.includes('上限'))status.value='请在当前材质上绘制';
    },
    move(e){
      const dx=e.clientX-x,dy=e.clientY-y,steps=Math.min(80,Math.ceil(Math.hypot(dx,dy)/3)),start=total;
      for(let i=1;i<=steps;i++)sample(x+dx*i/steps,y+dy*i/steps);
      x=e.clientX;y=e.clientY;
      if(total!==start)refresh();
    }
  };
}

function projectionTool({view,layer,root,tools,status,update}){
  const {scene,canvas,getCamera,bounds,request}=view;
  const center=bounds.getCenter(new THREE.Vector3()),span=Math.max(1e-6,...bounds.getSize(new THREE.Vector3()).toArray());
  const initial=layer.fillProjection;
  const warp=initial.mode==='warp';
  const pivot=new THREE.Object3D();
  // A detached input surface keeps OrbitControls and ordinary paint picks separate.
  const gizmo=new TransformControls(getCamera(),document.createElement('div'));
  const helper=gizmo.getHelper();
  pivot.userData.isSceneHelper=helper.userData.isSceneHelper=true;
  scene.add(pivot,helper);gizmo.attach(pivot);gizmo.setSpace('local');gizmo.setSize(.85);
  gizmo.addEventListener('change',request);
  const cage=[],modes=new Map();
  let p=structuredClone(initial),drag;
  const zero=[0,0,0];
  function sync(){
    // Rust samples R * (position - center) / (span * scale) - offset.
    const r=new THREE.Euler(...p.rotation.map(THREE.MathUtils.degToRad),'ZYX');
    pivot.quaternion.setFromEuler(r).invert().premultiply(worldAxes);
    pivot.position.fromArray(p.offset||zero).multiplyScalar(span*p.scale).applyQuaternion(pivot.quaternion).add(center);
    pivot.scale.setScalar(p.scale);pivot.updateMatrixWorld();helper.updateMatrixWorld(true);request();
  }
  function changed(){
    update({fillProjection:structuredClone(p)});
    const values=gizmo.mode==='translate'?p.offset:gizmo.mode==='rotate'?p.rotation:[p.scale];
    status.value=(values||zero).map(n=>Number(n.toFixed(3))).join('  ');
  }
  gizmo.addEventListener('objectChange',()=>{
    if(gizmo.mode==='scale'){
      const sizes=pivot.scale.toArray(),axis='XYZ'.indexOf(gizmo.axis);
      p.scale=limit(Math.abs(sizes[axis<0?0:axis]),.03125,20);
    }else if(gizmo.mode==='rotate'){
      const q=pivot.quaternion.clone().invert().multiply(worldAxes);
      p.rotation=new THREE.Euler().setFromQuaternion(q,'ZYX').toArray().slice(0,3).map(THREE.MathUtils.radToDeg);
    }
    p.offset=pivot.position.clone().sub(center).applyQuaternion(pivot.quaternion.clone().invert())
      .divideScalar(span*p.scale).toArray().map(v=>limit(v,-5,5));
    if(warp)p.offset[2]=0;
    changed();
  });
  function select(mode){
    const deform=mode==='warp';
    for(const [key,el] of modes)el.setAttribute('aria-pressed',String(key===mode));
    if(!deform)gizmo.setMode(mode);
    gizmo.enabled=helper.visible=!deform;
    root.dataset.axis='';
    gizmo.showZ=!(warp&&mode==='translate');
    for(const handle of cage)handle.hidden=!deform;
    status.value=deform?'拖动四角或弯曲点':'';
    sync();tick();
  }
  for(const [mode,name] of [['translate','移动'],['rotate','旋转'],['scale','缩放'],['warp','变形']]){
    if(mode==='warp'&&!warp)continue;
    modes.set(mode,button(tools,name,()=>select(mode)));
  }
  button(tools,'复位',()=>{
    p={...initial,scale:1,offset:[0,0,0],rotation:[0,0,0]};
    if(warp){p.bend=0;p.corners=zeroCorners();}
    sync();changed();
  });
  const zeroCorners=()=>Array.from({length:4},()=>[0,0]);
  if(warp)for(const name of ['左下','右下','左上','右上','弯曲']){
    const handle=button(root,name,()=>{});handle.className='material-tool-handle';
    cage.push(handle);
  }
  select('translate');
  function pointer(e){
    const b=canvas.getBoundingClientRect();
    return {x:2*(e.clientX-b.left)/b.width-1,y:1-2*(e.clientY-b.top)/b.height,button:e.button};
  }
  function point(x,y){
    const v=new THREE.Vector3(x,y,0).multiplyScalar(span*p.scale).applyQuaternion(pivot.quaternion)
      .add(pivot.position).project(getCamera());
    return new THREE.Vector2((1+v.x)*canvas.clientWidth/2,(1-v.y)*canvas.clientHeight/2);
  }
  function tick(){
    gizmo.camera=getCamera();
    if(gizmo.enabled)return;
    const corners=p.corners||zeroCorners();
    cage.forEach((handle,i)=>{
      const v=i===4?point(0,-(p.bend||0)):point((i%2-.5)-corners[i][0],(i<2?-.5:.5)-corners[i][1]);
      handle.style.left=limit(v.x,25,canvas.clientWidth-25)+'px';
      handle.style.top=limit(v.y,62,canvas.clientHeight-20)+'px';
    });
  }
  function hover(e){
    if(!gizmo.enabled)return;
    gizmo.pointerHover(pointer(e));
    root.dataset.axis=gizmo.axis||'';
  }
  return {tick,hover,
    down(e){
      if(gizmo.enabled){
        hover(e);helper.updateMatrixWorld(true);gizmo.pointerDown(pointer(e));return;
      }
      const i=cage.indexOf(e.target);
      if(i<0)return;
      const origin=point(0,0),x=point(.01,0).sub(origin).multiplyScalar(100),y=point(0,.01).sub(origin).multiplyScalar(100);
      drag={i,x,y,start:new THREE.Vector2(e.clientX,e.clientY),corners:p.corners||zeroCorners(),bend:p.bend||0};
    },
    move(e){
      if(gizmo.enabled){gizmo.pointerMove({...pointer(e),button:-1});return;}
      if(!drag)return;
      const {i,x,y,start,corners,bend}=drag,delta=new THREE.Vector2(e.clientX,e.clientY).sub(start);
      const det=x.cross(y);
      if(Math.abs(det)<.03*x.length()*y.length()||!det){status.value='请转动视角后再拖动';return;}
      const dx=delta.cross(y)/det,dy=x.cross(delta)/det;
      if(i===4)p.bend=limit(bend-dy,-1,1);
      else p.corners=corners.with(i,[limit(corners[i][0]-dx,-1,1),limit(corners[i][1]-dy,-1,1)]);
      status.value=(i===4?[p.bend]:p.corners[i]).map(v=>v.toFixed(3)).join('  ');
      update({fillProjection:structuredClone(p)});
    },
    up(){drag=null;gizmo.pointerUp({button:0});sync();},
    dispose(){scene.remove(helper,pivot);gizmo.dispose();request();}
  };
}
