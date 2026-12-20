import {convertWorkingColorDisplay,processWorkingColor,workingColorComponent,workingColorNeedsDisplay,workingColorTransferTable,writePaintColorPixels}
  from './uv-selection-geometry.mjs';

const profiles=processWorkingColor({action:'catalog'}),curves=new Map();
const profile=space=>Object.hasOwn(profiles,space)?profiles[space]:profiles.srgb;
export const hasWideGamut=space=>profile(space).wide;

export function preferredDisplaySpace(){
  return globalThis.matchMedia?.('(color-gamut: p3)').matches?'display-p3':'srgb';
}

// Raw data, masks and sRGB samples go to the browser as tagged sRGB ImageData.
export function imageDisplaySpace(space,canvasSpace){
  return hasWideGamut(space)&&canvasSpace==='display-p3'?'display-p3':'srgb';
}

const displayCss=(values,p3)=>p3?
  'color(display-p3 '+values.map(value=>value/255).join(' ')+')':'rgb('+values.join(' ')+')';

export function displayColorCss(hex,space){
  const {id,matrix}=profile(space);
  if(!matrix)return hex;
  const p3=imageDisplaySpace(space,preferredDisplaySpace())==='display-p3';
  return displayCss(processWorkingColor({action:'swatch',id,hex,p3}),p3);
}

export function writePickerWheel(target,side,value,space,display){
  writePaintColorPixels(target,'paint_color_wheel',profile(space).id,display==='display-p3',value,side);
}
export function writePickerField(target,width,height,hue,space,display){
  writePaintColorPixels(target,'paint_color_field',profile(space).id,display==='display-p3',hue,width,height);
}

export function pickerTrack(space,gray){
  const p3=imageDisplaySpace(space,preferredDisplaySpace())==='display-p3',count=gray?17:37;
  const samples=new Uint8Array(count*4);
  writePaintColorPixels(samples,'paint_color_ramp',profile(space).id,p3,gray,count);
  const stops=Array.from({length:count},(_,index)=>{
    const at=4*index;
    return displayCss([samples[at],samples[at+1],samples[at+2]],p3);
  });
  return 'linear-gradient(90deg,'+stops.join(',')+')';
}

export function setWorkingSwatch(input,space){
  if(space!=='srgb'&&!profile(space).matrix){
    delete input.dataset.workingSpace;input.style.removeProperty('--working-swatch');return;
  }
  input.dataset.workingSpace=space;
  input.style.setProperty('--working-swatch',displayColorCss(input.value,space));
}

export const decodeComponent=(value,space)=>workingColorComponent(profile(space).id,value,false);
export const encodeComponent=(value,space)=>workingColorComponent(profile(space).id,value,true);
export function workingColorCurve(space){
  const {id}=profile(space);
  if(!curves.has(id))curves.set(id,workingColorTransferTable(id));
  return curves.get(id);
}

export const workingHexToLab=(hex,space='srgb')=>processWorkingColor({action:'lab',space,hex});
export const labToWorkingHex=(lab,space='srgb')=>processWorkingColor({action:'hex',space,lab});
export const linearSRGBToWorkingMatrix=(space='srgb')=>processWorkingColor({action:'matrix',space});
export const preferredExrSpace=(space='srgb')=>processWorkingColor({action:'preferredExr',space});

export const needsDisplayRGB=(space,warnGamut,outputSpace)=>
  workingColorNeedsDisplay(profile(space).id,outputSpace==='display-p3',warnGamut);

export function writeDisplayRGB(target,pixels,space,warnGamut=false,outputSpace='srgb'){
  convertWorkingColorDisplay(target,pixels,profile(space).id,outputSpace==='display-p3',warnGamut);
}
