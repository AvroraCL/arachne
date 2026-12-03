import {renderLimits} from './render-limits.mjs';
import {processViewportSampling} from './uv-selection-geometry.mjs';
export {viewportConvergence} from './uv-selection-geometry.mjs';

export function viewportSamplingOptions(raw){
  return processViewportSampling({operation:'normalize',raw,limit:renderLimits.maxSamples});
}

export const viewportSamplingDefaults=Object.freeze(viewportSamplingOptions());

export const viewportSamplingKey='arachne-viewport-sampling-v1';
const legacyViewportSamplingKey='arachne-cycles-viewport-v1';

export function readViewportSampling(storage){
  const stored=storage.getItem(viewportSamplingKey)??storage.getItem(legacyViewportSamplingKey);
  return viewportSamplingOptions(JSON.parse(stored));
}

export function updateViewportSampling(current,patch){
  const fields=patch&&typeof patch==='object'&&!Array.isArray(patch)
    ?Object.fromEntries(Object.entries(patch).map(([key,value])=>[key,value??null])):patch;
  return processViewportSampling({operation:'update',current,patch:fields,limit:renderLimits.maxSamples});
}
