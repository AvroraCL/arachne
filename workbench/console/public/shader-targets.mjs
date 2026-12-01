import {createShaderTargetKernel} from './uv-selection-geometry.mjs';

// A pinned node target belongs to one project, even if another uses the same ID.
export function createShaderTargets(state={}){
  const {apply,close}=createShaderTargetKernel({pinsByProject:state.pinsByProject,pin:state.pin});
  function refreshName(doc,pin){
    const entries=pin&&doc?.paint?.[pin.library];
    const name=entries&&Object.hasOwn(entries,pin.id)?entries[pin.id]?.name:null;
    return typeof name==='string'&&pin.name!==name?apply({action:'name',project:doc.id,name}):pin;
  }
  return {
    current:doc=>refreshName(doc,apply({action:'current',project:doc?.id||null})),
    set:(doc,value)=>refreshName(doc,apply({action:'set',project:doc?.id||null,value})),
    snapshot:()=>apply({action:'snapshot'}),
    dispose:close
  };
}
