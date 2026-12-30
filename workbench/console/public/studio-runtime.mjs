// Preferences are local defaults. They never mutate a loaded project.
import {normalizeDesktopPreferences as schema} from './uv-selection-geometry.mjs';
import {applyResourceBudget} from './resource-budget.mjs';

export const categories=schema('studio-options',{});
export const keyCommands=schema('studio-keys',{});
export const fields=categories.flatMap(c=>c.fields);
export const capacityFields=fields.filter(f=>f.capacity);
export const localFields=fields.filter(f=>['path','folder'].includes(f.kind)).map(f=>f.id);
export const studio=Object.fromEntries(fields.map(f=>[f.id,f.value]));
export const activity=[];
export function recordActivity(message){
  if(!studio.logCount)return;
  activity.unshift(new Date().toLocaleTimeString()+'  '+message);
  activity.splice(studio.logCount);
}
export function penPressure(value,options=studio){
  const min=options.threshold/100;
  const t=Math.min(1,Math.max(0,(value-min)/(1-min)));
  return options.pressure==='soft'?Math.sqrt(t):options.pressure==='firm'?t*t:t;
}
export function applyStudio(p,root){
  const previous={...studio};
  Object.assign(studio,p.studio);
  applyResourceBudget(studio);
  activity.splice(studio.logCount);
  if(!root?.style)return;
  const s=root.style;
  s.setProperty('--studio-accent',studio.accent);
  if(studio.accent==='#4772b3'){
    s.removeProperty('--chrome-accent');s.removeProperty('--chrome-item-selected');
  }else{
    s.setProperty('--chrome-accent',studio.accent);s.setProperty('--chrome-item-selected',studio.accent);
  }
  const paths={projects:studio.projects,exports:studio.exports,assets:studio.assets};
  if(typeof window!=='undefined'){
    window.webkit?.messageHandlers?.arachne?.postMessage({type:'folders',...paths});
    window.arachneDesktop?.setFolders?.(paths);
  }
  root.dataset.customIcon=String(studio.icon!==16);
  s.setProperty('--studio-icon',studio.icon+'px');
  for(const [name,offset] of [['ui',0],['caption',-1],['small',-1],['label',0]]){
    if(studio.font===13)s.removeProperty('--paint-font-'+name);
    else s.setProperty('--paint-font-'+name,(studio.font+offset)+'px');
  }
  s.setProperty('--studio-scale',studio.scale/100);
  s.zoom=studio.scale===100?'':studio.scale+'%';
  root.lang=studio.locale==='en'?'en':'zh-CN';
  if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent('studio-changed',{detail:{previous,studio}}));
}
export function portableSettings(bundle,local={}){
  const copy=structuredClone(bundle);
  for(const id of localFields)copy.preferences.studio[id]=local[id]??'';
  for(const {id} of capacityFields)copy.preferences.studio[id]=local[id]??0;
  // An imported preset must not grant access or start following another session.
  copy.preferences.studio.agentAccess=local.agentAccess??'ticket';
  copy.preferences.studio.follow=local.follow??false;
  copy.preferences.studio.gpuBackend=local.gpuBackend??'auto';
  copy.preferences.studio.cliOutput=local.cliOutput??'auto';
  return copy;
}
