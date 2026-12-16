import {createViewport} from './viewport3d.mjs';
import {navigateView,navigationCommand} from './viewport-navigation.mjs';
import {createViewportNavigation} from './viewport-navigation-bar.mjs';
import {viewIcons} from './viewport-navigation-icons.mjs';
import {previewDisplayControls} from './viewport-display-controls.mjs';

export function createPreviewViewport(stage,settings,tr=zh=>zh,onPick){
  const host=document.createElement('div'),axisRoot=document.createElement('div');
  host.className='editor-viewport';
  axisRoot.className='vp-axis';axisRoot.dataset.axisSpace='blender';
  stage.append(host,axisRoot);
  const viewport=createViewport({host,axisRoot,localUI:true,animateAxes:true,previewOnly:true});
  const display=previewDisplayControls(viewport,tr);
  settings.prepend(display.bar);
  const ready=()=>host.dataset.state==='ready';
  const projection=()=>navigateView(viewport,'projection');
  let initial;
  const {nav,projectionButton}=createViewportNavigation(stage,{
    tr,projection,ready,move:(command,amount)=>viewport.navigate(command,amount),
    start:()=>{initial=viewport.readCamera();},
    end:cancelled=>{if(cancelled&&ready())viewport.applyCamera(initial);}
  });
  function syncProjection(){
    const ortho=viewport.getState().orthographic;
    if(projectionButton.getAttribute('aria-pressed')===String(ortho))return;
    projectionButton.innerHTML=viewIcons[ortho?'ortho':'perspective'];
    projectionButton.setAttribute('aria-pressed',String(ortho));
  }
  host.addEventListener('viewport-camera',syncProjection);
  if(onPick)host.addEventListener('click',event=>{
    if(ready()&&event.target.tagName==='CANVAS')onPick(viewport.previewHit(event));
  });
  host.addEventListener('keydown',event=>{
    if(!ready())return;
    if(!navigateView(viewport,navigationCommand(event)))return;
    event.preventDefault();event.stopPropagation();
  });
  return {
    show(scene,{textured=false,preserveView=false}={}){
      viewport.setExcludedObjects([]);
      viewport.showPreviewModel(scene,{preserveView});
      display.setTextured(textured);
      viewport.setActive(true);syncProjection();display.bar.inert=false;
    },
    exclude(names){viewport.setExcludedObjects(names);},
    clear(){
      display.bar.inert=true;viewport.setActive(false);viewport.showPreviewModel(null);
    },
    dispose(){
      viewport.dispose();display.bar.remove();nav.remove();axisRoot.remove();host.remove();
    }
  };
}
