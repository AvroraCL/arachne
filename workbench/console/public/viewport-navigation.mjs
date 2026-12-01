import * as THREE from 'three';
export {viewportNavigationCommand as navigationCommand,viewportCameraProjection as projectionCamera,
  viewportCameraAlignment as alignedCamera,viewportCameraMove as movedCamera} from './uv-selection-geometry.mjs';

// OrbitControls already turns ROTATE + Shift into PAN. Mapping Shift to
// MOUSE.PAN would invert it a second time and rotate instead.
export function configureNavigation(controls) {
  controls.enableDamping = false;
  controls.screenSpacePanning = true;
  controls.mouseButtons = {LEFT: null, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: null};
}

export function attachOrbitInput(canvas, getControls) {
  canvas.addEventListener('pointerdown', event => {
    const controls = getControls();
    controls.mouseButtons.MIDDLE = event.ctrlKey || event.metaKey ? THREE.MOUSE.DOLLY : THREE.MOUSE.ROTATE;
    controls.mouseButtons.LEFT = event.altKey ? (event.ctrlKey ? THREE.MOUSE.DOLLY : THREE.MOUSE.ROTATE) : null;
    canvas.focus({preventScroll: true});
  }, true);
}
