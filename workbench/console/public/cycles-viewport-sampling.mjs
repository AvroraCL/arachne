import {cyclesLimits} from './cycles-limits.mjs';
import {processViewportSampling} from './uv-selection-geometry.mjs';
export {viewportConvergence} from './uv-selection-geometry.mjs';

export function viewportSamplingOptions(raw){
  return processViewportSampling({operation:'normalize',raw,limit:cyclesLimits.maxSamples});
}

export const viewportSamplingDefaults=Object.freeze(viewportSamplingOptions());

export function updateViewportSampling(current,patch){
  const fields=patch&&typeof patch==='object'&&!Array.isArray(patch)
    ?Object.fromEntries(Object.entries(patch).map(([key,value])=>[key,value??null])):patch;
  return processViewportSampling({operation:'update',current,patch:fields,limit:cyclesLimits.maxSamples});
}
