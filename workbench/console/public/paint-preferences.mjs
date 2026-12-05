import {normalizeDesktopPreferences} from './uv-selection-geometry.mjs';

export const preferenceKey='arachne-paint-preferences-v1';
export const normalizePreferences=(raw={})=>normalizeDesktopPreferences('preferences',raw);
export const normalizeBrush=(raw={})=>normalizeDesktopPreferences('brush',raw);
export const normalizeSettingsBundle=raw=>normalizeDesktopPreferences('settings',raw);
export const readSettingsBundle=raw=>normalizeDesktopPreferences('stored-settings',raw);
export const preferenceDefaults=Object.freeze(normalizePreferences());
export const shortcutGroups=normalizeDesktopPreferences('shortcut-groups',{});
export const brushDefaults=Object.freeze(normalizeBrush());

export function loadPreferences(storage){
  try{return normalizeDesktopPreferences('stored-preferences',JSON.parse(storage.getItem(preferenceKey))||{});}catch{return {...preferenceDefaults};}
}
export function applyAppearance(p,root=document.documentElement){
  root.dataset.uiDensity=p.density;root.dataset.motion=p.motion;
}
export function saveSettingsBundle(storage,raw){
  const bundle=normalizeSettingsBundle(raw),b=bundle.brush;
  const values={[preferenceKey]:bundle.preferences};
  if(b)values['arachne-paint-brush-v1']={'brush-radius':b.worldRadius,'brush-uv-radius':b.uvRadius,'brush-hardness':b.hardness,
    'brush-opacity':b.opacity,'brush-uv-pressure':b.pressure,mirrorX:b.mirror};
  if(bundle.display)values['arachne-paint-display']=bundle.display;
  const before=new Map();
  try{
    for(const key of Object.keys(values))before.set(key,storage.getItem(key));
    for(const [key,value] of Object.entries(values))storage.setItem(key,JSON.stringify(value));
  }catch{
    for(const [key,value] of before)try{if(value===null)storage.removeItem(key);else storage.setItem(key,value);}catch{}
    throw Error('无法保存本机设置，请检查浏览器存储空间');
  }
  return bundle;
}

// Keep modified editing chords such as Ctrl+B available to their original handlers.
export function drawingToolKey(event,bindings=preferenceDefaults.bindings){
  const key=event.key.toLowerCase();
  if(event.ctrlKey||event.metaKey||event.altKey)return key;
  for(const [id,,original] of shortcutGroups[0].actions){
    if(bindings[id].toLowerCase()===key)return original.toLowerCase();
  }
  return shortcutGroups[0].actions.some(([, ,original])=>original.toLowerCase()===key)?'':key;
}
