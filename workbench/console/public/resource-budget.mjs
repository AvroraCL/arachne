import {graphicsBackend} from './graphics-backend.mjs';
import {normalizeDesktopPreferences as schema} from './uv-selection-geometry.mjs';

let host={},rendererName='',preferences={};
const listeners=new Set();
export const resourceBudget=resolveBudget({});
export function onResourceBudgetChange(fn){
  listeners.add(fn);
  return ()=>listeners.delete(fn);
}
export function selectDevice({adapters=[],...system},renderer){
  const name=renderer.toLowerCase();
  if(graphicsBackend(name)==='Software')return system;
  const matches=adapters.filter(card=>card.name&&name.includes(card.name.toLowerCase()));
  // Never add the capacities of multiple GPUs. If the browser masks the
  // renderer, avoid assuming the discrete GPU is the one driving WebGL.
  const card=matches.length===1?matches[0]:adapters.length===1?adapters[0]:null;
  return {...system,...card};
}
export function resolveBudget(studio,device=selectDevice(host,rendererName)){
  return {...schema('resource-budget',{studio,device}),device};
}
export function applyResourceBudget(options){
  preferences=options;
  const previous={...resourceBudget};
  Object.assign(resourceBudget,resolveBudget(options));
  for(const notify of listeners)notify(resourceBudget,previous);
}
export function bindResourceRenderer(renderer){
  const gl=renderer.getContext();
  const info=gl.getExtension('WEBGL_debug_renderer_info');
  const name=info?String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)):'';
  if(rendererName!==name){
    rendererName=name;
    applyResourceBudget(preferences);
  }
  return graphicsBackend(name);
}
export async function refreshResourceDevice(){
  try{
    const response=await fetch('/api/resource-device',{signal:AbortSignal.timeout(3200)});
    if(!response.ok)return;
    const data=await response.json();
    if(!Array.isArray(data.adapters))return;
    host=data;
  }catch{return;}
  applyResourceBudget(preferences);
}
