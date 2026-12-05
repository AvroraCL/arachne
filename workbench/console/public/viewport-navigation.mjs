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

export function attachOrbitInput(canvas, getControls, selectionCenter) {
  const updateZoom=()=>{getControls().zoomSpeed=preferences.invertZoom?-1:1;};
  canvas.addEventListener('wheel',updateZoom,{capture:true,passive:true});
  canvas.addEventListener('pointerdown', event => {
    const controls = getControls();
    updateZoom();
    const orbit=(event.button===1||event.button===0&&event.altKey)&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey;
    if(orbit&&controls.enabled&&preferences.orbitSelection){
      const center=selectionCenter?.();
      if(center)controls.target.copy(center);
    }
    controls.mouseButtons.MIDDLE = event.ctrlKey || event.metaKey ? THREE.MOUSE.DOLLY : THREE.MOUSE.ROTATE;
    controls.mouseButtons.LEFT = event.altKey ? (event.ctrlKey ? THREE.MOUSE.DOLLY : THREE.MOUSE.ROTATE) : null;
    canvas.focus({preventScroll: true});
  }, true);
}
