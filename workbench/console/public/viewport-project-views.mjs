import {planViewportRestore} from './uv-selection-geometry.mjs';

export function createViewportProjectViews(state, legacyProject) {
  const views=new Map();
  function remember(id, view) {
    const plan=planViewportRestore(id,view?.camera,view?.returnCamera,view?.surface,[...views.keys()]);
    if(!plan)return;
    const {surface}=view;
    views.delete(id);
    if(plan.evict!==null)views.delete(plan.evict);
    views.set(id,{
      camera:view.camera,
      ...(plan.surface?{surface:{binding:surface.binding,objectId:surface.objectId,name:surface.name}}:{}),
      ...(view.cameraFrame?{cameraFrame:true}:{}),
      ...(view.projectCameraView?{projectCameraView:true}:{}),
      ...(plan.returnCamera?{returnCamera:view.returnCamera}:{}),
      ...((view.renderPaused??view.cyclesPaused)===true?{renderPaused:true}:{})
    });
  }
  for(const [id,view] of Object.entries(state.projectViews??{}))remember(id,view);
  if(!views.size)remember(legacyProject,state);
  return {read:id=>views.get(id),remember,snapshot:()=>Object.fromEntries(views)};
}
