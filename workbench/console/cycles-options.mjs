import {exrSpaces} from './public/render-exr-color.mjs';
import {cyclesLimits,cyclesFormats,renderPngSpaces} from './public/cycles-limits.mjs';
import {captureDeliverySettings,renderPresetPreferences} from './public/paint-delivery-options.mjs';
import {cyclesLightPaths} from './public/cycles-light-paths.mjs';
import {cyclesRenderPasses,cyclesPassBudget} from './public/cycles-render-passes.mjs';
import {processRenderOptions} from './public/uv-selection-geometry.mjs';

const catalog={limits:cyclesLimits,formats:cyclesFormats,pngSpaces:Object.keys(renderPngSpaces),exrSpaces:Object.keys(exrSpaces),
  lightPaths:cyclesLightPaths,renderPasses:cyclesRenderPasses,passBudget:cyclesPassBudget};

export function cyclesOptions(raw={},{minDimension=cyclesLimits.minDimension}={}){
  // JSON turns nonfinite numbers into null, which is valid for these optional fields.
  for(const key of ['textureJobId','camera'])if(typeof raw?.[key]==='number'&&!Number.isFinite(raw[key]))
    raw={...raw,[key]:false};
  return processRenderOptions({operation:'options',raw,minDimension,catalog});
}

export function resolvePaintRenderSettings(paint,{settings,useProjectCamera,useProjectPreset}){
  if([useProjectCamera,useProjectPreset].some(value=>value!==undefined&&typeof value!=='boolean'))
    throw Error('工程渲染选项无效');
  if(useProjectPreset){
    if(!paint.renderPreset)throw Error('请先保存工程渲染预设');
    if(settings!==undefined&&(!settings||typeof settings!=='object'||Array.isArray(settings)||Object.keys(settings).some(key=>key!=='device')))
      throw Error('使用工程渲染预设时只可指定本机渲染设备');
    const preferences=renderPresetPreferences(paint.renderPreset,settings?.device??'auto');
    return cyclesOptions(captureDeliverySettings(useProjectCamera?{...preferences,framing:'saved'}:preferences,null,paint.renderCamera));
  }
  if(!useProjectCamera)return settings;
  if(settings?.camera!=null)throw Error('工程渲染相机和指定相机只能选择一个');
  if(!paint.renderCamera)throw Error('请先保存工程的渲染相机');
  return {...cyclesOptions(settings??{}),camera:paint.renderCamera};
}
