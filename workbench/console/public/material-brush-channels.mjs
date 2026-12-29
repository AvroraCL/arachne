import {paintChannels} from './paint-channels.mjs';

// Brush preferences are local to this layer, shared by the viewport and UV
// canvas. A layer switch still controls compositing and limits every write.
export const brushChannelKey=(project,slot,layer)=>'arachne-brush-channels:'+JSON.stringify([project,slot,layer]);
const transient=new Map();
export function readBrushChannels(key){
  if(transient.has(key))return transient.get(key);
  try{
    const saved=JSON.parse(localStorage.getItem(key));
    if(saved&&typeof saved==='object'&&!Array.isArray(saved))return saved;
  }catch{}
  return {};
}
export function setBrushChannel(key,name,enabled){
  const next={...readBrushChannels(key),[name]:enabled};
  try{localStorage.setItem(key,JSON.stringify(next));transient.delete(key);}
  catch{transient.set(key,next);}
}
export function materialBrushChannels(channels,settings){
  // Retain the color brush's defaults. A layer with only metal/roughness
  // enabled has no color channel to paint, so use the available scalar data.
  const scalarOnly=!paintChannels.some(name=>channels[name]&&!['metallic','roughness'].includes(name));
  return Object.fromEntries(paintChannels.map(name=>{
    const defaultOn=scalarOnly||!['metallic','roughness'].includes(name);
    const selected=typeof settings[name]==='boolean'?settings[name]:defaultOn;
    return [name,channels[name]===true&&selected];
  }));
}
