import * as THREE from 'three';
import {preferenceDefaults} from './paint-preferences.mjs';
import {viewportNavigationCommand} from './uv-selection-geometry.mjs';

let preferences=preferenceDefaults;
export function setNavigationPreferences(next){preferences=next;}
export function laptopViewCommand(event){
  if(preferences.laptopViews&&event.altKey&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&/^Digit\d$/.test(event.code))
    return ['front','right','top'].find(view=>preferences.bindings[view]==='Alt+'+event.code.slice(-1))??null;
  return null;
}
export function navigationCommand(event){return laptopViewCommand(event)??viewportNavigationCommand(event);}
export {viewportCameraProjection as projectionCamera,
  viewportCameraAlignment as alignedCamera,viewportCameraMove as movedCamera} from './uv-selection-geometry.mjs';

// OrbitControls already turns ROTATE + Shift into PAN. Mapping Shift to
// MOUSE.PAN would invert it a second time and rotate instead.
export function configureNavigation(controls) {
  controls.enableDamping = false;
  controls.screenSpacePanning = true;
  controls.mouseButtons = {LEFT: null, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: null};
}

export function useOrbitPivot(controls,selectionCenter){
  if(preferences.orbitSelection){
    const center=selectionCenter?.();
    if(center)controls.target.copy(center);
  }
}

export function attachOrbitInput(canvas, getControls, selectionCenter) {
  const updateZoom=()=>{getControls().zoomSpeed=preferences.invertZoom?-1:1;};
  canvas.addEventListener('wheel',updateZoom,{capture:true,passive:true});
  canvas.addEventListener('pointerdown', event => {
    const controls = getControls();
    updateZoom();
    const orbit=(event.button===1||event.button===0&&event.altKey)&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey;
    if(orbit&&controls.enabled&&controls.enableRotate)useOrbitPivot(controls,selectionCenter);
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
