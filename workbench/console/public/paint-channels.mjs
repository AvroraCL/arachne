import {materialGraphSchema} from './uv-selection-geometry.mjs';

// Stable legacy prefix: RGB, metal, rough, diagnostics. V2 appends the other maps.
export const channelSpecs=materialGraphSchema().channels;
export const paintChannels=Object.keys(channelSpecs),legacyChannels=paintChannels.slice(0,3);
const materialBlendChoices=[
  ['normal','正常'],['multiply','正片叠底'],['screen','滤色'],['overlay','叠加'],
  ['add','相加'],['subtract','相减'],['darken','取较小值'],['lighten','取较大值'],['difference','差值']
];
const normalBlendChoices=[['normal','替换'],['normalCombine','叠加法线细节']];
export const channelBlendChoices=channel=>channel==='normal'?normalBlendChoices:materialBlendChoices;
export const layerChannelBlend=(layer,channel)=>(channel==='color'?layer?.blend:layer?.channelBlend?.[channel])??'normal';
export const channelDefaults=Object.fromEntries(paintChannels.map(k=>[k,channelSpecs[k].value]));
export const effectiveValues=values=>({...channelDefaults,...values});
export const baseChannelEnabled=(paint,key)=>paint.baseChannels?.[key]!==false;
export const effectiveBaseValues=paint=>Object.fromEntries(paintChannels.map(k=>[k,baseChannelEnabled(paint,k)?(paint.base[k]??channelDefaults[k]):channelDefaults[k]]));
export function activePaintChannels(paint){
  if(!paint)return legacyChannels;
  return paintChannels.filter(k=>legacyChannels.includes(k)||baseChannelEnabled(paint,k)&&(Object.hasOwn(paint.base,k)||paint.baseChannels?.[k]===true)||
    paint.layers.some(l=>l.channels?.[k]===true)||paint.materialGraph?.nodes.some(n=>n.type==='pbr'&&Object.hasOwn(n.params,k))||
    paint.materialGraph?.links.some(l=>l.to.port===k));
}
export const liveStride=(pixels,size)=>pixels.length/(size*size);
export function channelPixel(pixels,start,channel,stride){
  const spec=channelSpecs[channel]||channelSpecs.color,o=spec.offset;
  if(o>=stride)return spec.type==='color'?spec.value.slice(1).match(/../g).map(n=>parseInt(n,16)):Array(3).fill(Math.round(spec.value*255));
  return spec.type==='color'?[pixels[start+o],pixels[start+o+1],pixels[start+o+2]]:Array(3).fill(pixels[start+o]);
}
