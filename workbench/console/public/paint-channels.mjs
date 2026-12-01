import {materialGraphSchema,materialStackSchema,processPaintMaterials} from './uv-selection-geometry.mjs';

// Stable legacy prefix: RGB, metal, rough, diagnostics. V2 appends the other maps.
export const channelSpecs=materialGraphSchema().channels;
export const paintChannels=Object.keys(channelSpecs),legacyChannels=paintChannels.slice(0,3);
const {channelBlends,normalBlends}=materialStackSchema();
export const channelBlendChoices=channel=>channel==='normal'?normalBlends:channelBlends;
export const layerChannelBlend=(layer,channel)=>(channel==='color'?layer?.blend:layer?.channelBlend?.[channel])??'normal';
export const channelDefaults=Object.fromEntries(paintChannels.map(k=>[k,channelSpecs[k].value]));
export const effectiveValues=values=>({...channelDefaults,...values});
export const baseChannelEnabled=(paint,key)=>paint.baseChannels?.[key]!==false;
export const effectiveBaseValues=paint=>Object.fromEntries(paintChannels.map(k=>[k,baseChannelEnabled(paint,k)?(paint.base[k]??channelDefaults[k]):channelDefaults[k]]));
export function activePaintChannels(paint){
  if(!paint)return legacyChannels;
  const {base,baseChannels,materialGraph,layers}=paint;
  return processPaintMaterials({channelsOnly:true,base,baseChannels,graph:materialGraph,layers:layers.map(({channels})=>({channels}))});
}
export const liveStride=(pixels,size)=>pixels.length/(size*size);
export function channelDefaultPixel(channel){
  const spec=channelSpecs[channel]||channelSpecs.color;
  return spec.type==='color'?spec.value.slice(1).match(/../g).map(n=>parseInt(n,16)):Array(3).fill(Math.round(spec.value*255));
}
