import {createBrushBindingKernel} from './uv-selection-geometry.mjs';

// Each painter applies panel and persistence effects from its own binding.
export function createBrushBinding({project,painter,onApplied=()=>{}}){
  const {apply,close}=createBrushBindingKernel();
  function sync(reselect=false){
    if(painter.isEditing()){
      if(reselect)apply({action:'sync',editing:true,reselect});
      return;
    }
    const doc=project.document,target=project.resource;
    const preset=target?.library==='brushes'&&doc?.paint.brushes?.[target.id],draft=project.brushDraft;
    const brush=preset?{project:doc.id,revision:doc.revision,id:target.id,graph:preset.graph??null}:null;
    const preview=brush&&draft?.origin.target?{project:draft.origin.id,revision:draft.origin.revision,id:draft.origin.target.id,graph:draft.graph}:null;
    for(const step of apply({action:'sync',editing:false,reselect,brush,preview})){
      if(step.snapshot)apply({action:'snapshot',settings:painter.getSettings()});
      else{
        painter.setSettings(step.settings,{persist:step.persist});
        onApplied(step.settings);
      }
    }
  }
  return {sync,dispose:close};
}
