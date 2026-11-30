import {paintColorGray,paintColorHSV,paintColorRGB} from './uv-selection-geometry.mjs';

const valid=value=>typeof value==='string'&&/^#[a-f0-9]{6}$/i.test(value);
export function maskGray(hex){
  if(!valid(hex))throw Error('颜色无效');
  return paintColorGray(parseInt(hex.slice(1),16),false)/255;
}
export function grayColor(hex,gamma=false){
  if(!valid(hex))throw Error('颜色无效');
  const value=paintColorGray(parseInt(hex.slice(1),16),gamma).toString(16).padStart(2,'0');
  return '#'+value.repeat(3);
}
export function normalizePaintHex(raw){
  if(typeof raw!=='string')return null;
  const value=raw.trim().toLowerCase().replace(/^#/,'');
  if(/^[\da-f]{6}$/.test(value))return '#'+value;
  if(/^[\da-f]{3}$/.test(value))return '#'+[...value].map(n=>n+n).join('');
  return null;
}
export const paintHsv=hex=>paintColorHSV(parseInt(hex.slice(1),16));
export const paintHex=({h,s,v})=>'#'+paintColorRGB(h,s,v).toString(16).padStart(6,'0');
export function createPaintColors(saved){
  const pairs={};
  for(const target of ['paint','mask']){
    const pair=saved?.[target]||{};
    pairs[target]={foreground:valid(pair.foreground)?pair.foreground.toLowerCase():'#000000',
      background:valid(pair.background)?pair.background.toLowerCase():'#ffffff'};
    if(target==='mask')for(const key of ['foreground','background'])pairs[target][key]=grayColor(pairs[target][key]);
  }
  return {
    pair(target='paint'){return {...pairs[target]};},
    set(target,slot,value){
      if(!Object.hasOwn(pairs,target)||!['foreground','background'].includes(slot)||!valid(value))throw Error('颜色参数无效');
      pairs[target][slot]=target==='mask'?grayColor(value):value.toLowerCase();
    },
    swap(target='paint'){
      const pair=pairs[target];[pair.foreground,pair.background]=[pair.background,pair.foreground];
    },
    reset(target='paint'){pairs[target]={foreground:'#000000',background:'#ffffff'};},
    snapshot(){return {paint:{...pairs.paint},mask:{...pairs.mask}};}
  };
}
