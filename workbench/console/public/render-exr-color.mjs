import {processRenderOutput} from './uv-selection-geometry.mjs';

const {defaultSpace,spaces}=processRenderOutput({action:'exrCatalog'});
export const defaultExrSpace=defaultSpace;
export const exrSpaces=Object.freeze(spaces);

export function fillExrSpaceSelect(select){
  select.replaceChildren(...Object.entries(exrSpaces).map(([id,spec])=>new Option(spec.label,id)));
}
