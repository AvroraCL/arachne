import {renderOptionsCatalog} from './public/render-limits.mjs';
import {processRenderOptions} from './public/uv-selection-geometry.mjs';

function serializableOptions(raw){
  // JSON turns nonfinite numbers into null, which is valid for these optional fields.
  for(const key of ['textureJobId','camera'])if(typeof raw?.[key]==='number'&&!Number.isFinite(raw[key]))
    raw={...raw,[key]:false};
  return raw;
}

export function pathTraceOptions(raw={}){
  return processRenderOptions({operation:'pathTrace',raw:serializableOptions(raw),catalog:renderOptionsCatalog});
}

export function resolvePaintRenderSettings(paint,{settings,useProjectCamera,useProjectPreset}){
  const result=processRenderOptions({operation:'delivery',catalog:renderOptionsCatalog,request:{
    action:'resolveProject',request:{settings:serializableOptions(settings),useProjectCamera,useProjectPreset},
    preset:paint.renderPreset,savedCamera:paint.renderCamera
  }});
  return result.passthrough?settings:result.settings;
}
