import {processRenderOptions} from './uv-selection-geometry.mjs';

const {passes,budget}=processRenderOptions({operation:'passCatalog'});
export const cyclesRenderPasses=Object.freeze(passes);
export const cyclesPassBudget=budget;

export function checkCyclesRenderPasses(value,width,height){
  return processRenderOptions({operation:'passes',raw:value??null,width,height});
}
