import {defaultExrSpace,exrSpaces} from './render-exr-color.mjs';

export const cyclesLimits=Object.freeze({minDimension:128,maxDimension:4096,maxSamples:4096});
export const minCyclesViewportDimension=16;
export const cyclesViewportLimits=Object.freeze({
  draft:Object.freeze({size:1024,pixels:960,samples:16}),
  detail:Object.freeze({size:4096,pixels:1536,samples:32})
});
export const cyclesFormats=Object.freeze({
  PNG:Object.freeze({label:'PNG',extension:'png',depths:Object.freeze([8,16])}),
  OPEN_EXR:Object.freeze({label:'OpenEXR',extension:'exr',depths:Object.freeze([16,32])})
});

export const renderPngSpaces={srgb:'sRGB','display-p3':'Display P3','adobe-rgb':'Adobe RGB (1998)',
  'prophoto-rgb':'ProPhoto RGB',rec709:'Rec.709','rec709-g24':'Rec.709（Gamma 2.4）',rec2020:'Rec.2020'};
export const renderOptionsCatalog={limits:cyclesLimits,formats:cyclesFormats,pngSpaces:Object.keys(renderPngSpaces),
  exrSpaces:Object.keys(exrSpaces),defaultExrSpace};
export function fillPngSpaceSelect(select){
  select.replaceChildren(...Object.entries(renderPngSpaces).map(([id,name])=>new Option(name,id)));
}
