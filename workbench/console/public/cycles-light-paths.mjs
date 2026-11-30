import {processRenderOptions} from './uv-selection-geometry.mjs';

const {fields,defaults}=processRenderOptions({operation:'lightPathCatalog'});
export const cyclesLightPaths=Object.freeze(fields);
export const cyclesLightPathDefaults=Object.freeze(defaults);

export function checkCyclesLightPaths(input){
  return processRenderOptions({operation:'lightPaths',raw:input??null});
}
