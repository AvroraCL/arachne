import {levelChannels} from './material-levels.mjs';
import {newMaskEffect} from './paint-mask-effects.mjs';
import {channelSpecs} from './paint-channels.mjs';

export const effectIdAt=(effect,index)=>effect.id||'legacy-'+index;
export const effectProp=target=>target==='mask'?'maskEffects':'layerEffects';

// Update focus after the write succeeds, before run() renders the returned document.
// A retry must keep targeting the same effect, even for position-based legacy IDs.
export async function saveEffectEdit(session,layerId,prop,fromId,toId,save){
  const {activeEffect,layerSelectionGeneration}=session;
  const result=await save();
  if(result&&session.layerSelectionGeneration===layerSelectionGeneration&&session.activeEffect===activeEffect&&
     session.selected===layerId&&effectProp(session.paintTarget)===prop&&(activeEffect?.effectId??null)===fromId){
    session.activeEffect=toId?{layerId,prop,effectId:toId}:null;
  }
  return result;
}

export const colorFilterKinds=['blur','directionalBlur','sharpen','dilate','erode'];
export const colorAdjustments=['hsl','gradientMap','replaceColor'];
const colorEffectKinds=['levels',...colorAdjustments,'fill','paint',...colorFilterKinds];
export function layerEffectKinds(l){
  if(l.channels?.color)return colorEffectKinds;
  return [...(levelChannels(l).length?['levels']:[]),...(filterChannels(l).length?colorFilterKinds:[])];
}
export const scalarChannels=['metallic','roughness','height','alpha','ao'];
export function filterChannels(l,current){
  return ['color',...scalarChannels].filter(k=>l.channels?.[k]||k===current).map(k=>[k,channelSpecs[k].name]);
}
export function createStackEffect(kind,layer,color,selectedChannel){
  const effect={...newMaskEffect(kind),id:crypto.randomUUID()};
  if(kind==='levels'&&color)effect.channel=levelChannels(layer)[0][0];
  if(color&&colorFilterKinds.includes(kind)){
    const options=filterChannels(layer);
    effect.channel=options.find(([k])=>k===selectedChannel)?.[0]||options[0][0];
  }
  return effect;
}
export const maskGeneratorKinds=new Set(['edgeWear','microRelief','surfaceNoise','height','facing','chipping','rust','oil','dust']);
export const colorEffectIcon=kind=>['fill','paint'].includes(kind)?maskEffectIcon(kind):'adjustment';
export const maskEffectIcon=kind=>kind==='paint'?'brush':kind==='fill'?'fillLayer':maskGeneratorKinds.has(kind)?'wand':kind==='levels'?'adjustment':kind==='invert'?'maskInvert':kind==='anchor'?'chain':'mask';
