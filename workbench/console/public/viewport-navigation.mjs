import * as THREE from 'three';
import {preferenceDefaults} from './paint-preferences.mjs';
import {viewportNavigationCommand} from './uv-selection-geometry.mjs';

let preferences=preferenceDefaults;
export function setNavigationPreferences(next){preferences=next;}
export function laptopViewCommand(event){
  if(event.altKey&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&/^Digit\d$/.test(event.code))
    return ['front','right','top'].find(view=>(preferences.laptopViews||preferences.keymap?.['modeling.'+view])&&
      preferences.bindings[view]==='Alt+'+event.code.slice(-1))??null;
  return null;
}
export function navigationCommand(event){return laptopViewCommand(event)??viewportNavigationCommand(event);}
// Project views can override framing and selection. A preview only moves its own camera.
export function navigateView(viewport,command,hooks={}){
  if(command==='zoomIn'||command==='zoomOut'){
    const factor=command==='zoomIn'?.82:1/.82;
    if(hooks.move)hooks.move('zoom',factor);else viewport.navigate('zoom',factor);
    hooks.commit?.();
  }else if(['orbitLeft','orbitRight','orbitUp','orbitDown','opposite'].includes(command)){
    hooks.free?.();viewport.navigate(command);hooks.commit?.();
  }else if(command==='local')return hooks.local?.()??false;
  else{
    if(!['front','back','left','right','top','bottom','projection','fit','focus'].includes(command))return false;
    hooks.leaveFrame?.();
    if(command==='projection')viewport.projection(!viewport.getState().orthographic);
    else if(command==='focus'&&hooks.focus)hooks.focus();
    else if(command==='fit'||command==='focus')viewport.fit();
    else viewport.direction(command);
  }
  return true;
}
export {viewportCameraProjection as projectionCamera,
  viewportCameraAlignment as alignedCamera,viewportCameraMove as movedCamera} from './uv-selection-geometry.mjs';

// OrbitControls already turns ROTATE + Shift into PAN. Mapping Shift to
// MOUSE.PAN would invert it a second time and rotate instead.
export function configureNavigation(controls) {
  controls.enableDamping = false;
  controls.screenSpacePanning = true;
  controls.mouseButtons = {LEFT: null, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: null};
}

// OrbitControls clamps the eye on every update, even with no user input.
// Navigation limits must include the pose just restored or sampled.
export function setOrbitDistanceLimits(controls,radius){
  const distance=controls.object.position.distanceTo(controls.target);
  controls.minDistance=Math.min(radius*.05,distance);
  controls.maxDistance=Math.max(radius*40,distance);
}

export function useOrbitPivot(controls,selectionCenter){
  if(preferences.orbitSelection){
    const center=selectionCenter?.();
    if(center)controls.target.copy(center);
  }
}

// Orbit on the camera's local axes so free rotation can cross the poles.
function turn(controls,dx,dy,free){
  const camera=controls.object,offset=camera.position.clone().sub(controls.target);
  const k=-2*Math.PI*controls.rotateSpeed/Math.max(1,controls.domElement.clientHeight);
  const right=new THREE.Vector3(1,0,0).applyQuaternion(camera.quaternion);
  const up=free?new THREE.Vector3(0,1,0).applyQuaternion(camera.quaternion):camera.up;
  const q=new THREE.Quaternion().setFromAxisAngle(up,k*dx)
    .multiply(new THREE.Quaternion().setFromAxisAngle(right,k*dy));
  offset.applyQuaternion(q);
  if(free)camera.up.applyQuaternion(q);
  camera.position.copy(controls.target).add(offset);
  camera.lookAt(controls.target);controls.update();
}
export function attachOrbitInput(canvas, getControls, selectionCenter, surface) {
  const options=()=>preferences.studio??preferenceDefaults.studio;
  function updateZoom(){
    const c=getControls(),s=options();
    c.zoomSpeed=(preferences.invertZoom?-1:1)*s.zoomSpeed/100;
    c.rotateSpeed=s.orbitSpeed/100;c.panSpeed=s.panSpeed/100;c.zoomToCursor=s.cursorZoom;
  }
  let drag=null;
  canvas.addEventListener('wheel',e=>{
    updateZoom();
    const c=getControls(),mode=options().trackpad;
    if(!c.enabled||e.ctrlKey||e.metaKey||e.deltaMode!==0||mode==='zoom')return;
    if(mode==='orbit'&&!c.enableRotate||mode==='pan'&&!c.enablePan)return;
    e.preventDefault();e.stopImmediatePropagation();
    c.dispatchEvent({type:'start'});
    if(mode==='orbit')turn(c,e.deltaX,e.deltaY,options().orbit==='trackball');
    else{
      const camera=c.object;
      const span=camera.isOrthographicCamera?(camera.top-camera.bottom)/camera.zoom:
        2*camera.position.distanceTo(c.target)*Math.tan(THREE.MathUtils.degToRad(camera.fov)/2);
      const shift=new THREE.Vector3(e.deltaX,-e.deltaY,0).multiplyScalar(c.panSpeed*span/Math.max(1,canvas.clientHeight)).applyQuaternion(camera.quaternion);
      camera.position.add(shift);c.target.add(shift);c.update();
    }
    c.dispatchEvent({type:'end'});
  },{capture:true,passive:false});
  canvas.addEventListener('pointermove',e=>{
    if(!drag||e.pointerId!==drag.id)return;
    e.stopImmediatePropagation();turn(drag.c,e.clientX-drag.x,e.clientY-drag.y,true);
    drag.x=e.clientX;drag.y=e.clientY;
  },true);
  function finish(e){
    if(!drag||drag.id!==e.pointerId)return;
    const {c}=drag;drag=null;c.dispatchEvent({type:'end'});
  }
  for(const type of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(type,finish,true);
  canvas.addEventListener('pointerdown', event => {
    const controls = getControls();
    updateZoom();
    const orbit=(event.button===1||event.button===0&&event.altKey)&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey;
    if(orbit&&controls.enabled&&controls.enableRotate){
      const center=preferences.orbitSelection&&selectionCenter?.();
      const hit=center||options().depth&&surface?.(event);
      if(hit)controls.target.copy(hit);
      if(options().orbit==='trackball'){
        canvas.focus({preventScroll:true});event.preventDefault();event.stopImmediatePropagation();
        canvas.setPointerCapture(event.pointerId);
        drag={id:event.pointerId,x:event.clientX,y:event.clientY,c:controls};
        controls.dispatchEvent({type:'start'});return;
      }
    }
    controls.mouseButtons.MIDDLE = event.ctrlKey || event.metaKey ? THREE.MOUSE.DOLLY : THREE.MOUSE.ROTATE;
    controls.mouseButtons.LEFT = event.altKey ? (event.ctrlKey ? THREE.MOUSE.DOLLY : THREE.MOUSE.ROTATE) : null;
    canvas.focus({preventScroll: true});
  }, true);
}


export function bindViewDrag(button,{ready,start,move,end,accept=event=>event.button===0,capture=false}){
  let pointer=null,x,y,moved=false,listeners;
  button.addEventListener('pointerdown',event=>{
    if(pointer!==null||!event.isPrimary||!accept(event)||!ready())return;
    pointer=event.pointerId;x=event.clientX;y=event.clientY;moved=false;
    button.setPointerCapture(pointer);
    listeners=new AbortController();
    window.addEventListener('keydown',key=>{
      if(key.key==='Escape'){key.preventDefault();key.stopImmediatePropagation();finish(true);}
    },{capture:true,signal:listeners.signal});
    window.addEventListener('blur',()=>finish(true),{signal:listeners.signal});
    event.preventDefault();event.stopPropagation();
  },{capture});
  function update(event){
    if(event.pointerId!==pointer)return;
    const dx=event.clientX-x,dy=event.clientY-y;
    if(!moved&&Math.hypot(dx,dy)<3)return;
    if(!dx&&!dy)return;
    if(!moved){moved=true;start();button.dataset.dragging='';}
    move(dx,dy);
    x=event.clientX;y=event.clientY;
  }
  function finish(cancelled){
    const id=pointer;
    pointer=null;listeners.abort();
    if(moved){delete button.dataset.dragging;end(cancelled);}
    if(button.hasPointerCapture(id))button.releasePointerCapture(id);
  }
  button.addEventListener('pointermove',update);
  for(const type of ['pointerup','pointercancel','lostpointercapture'])button.addEventListener(type,event=>{
    if(event.pointerId!==pointer)return;
    if(type==='pointerup')update(event);
    finish(type!=='pointerup');
  });
}
