import {processRenderAppearance,renderDisplayParameters} from './uv-selection-geometry.mjs';

export const renderTransforms={
  AgX:'AgX',Standard:'标准', 'Khronos PBR Neutral':'中性 PBR',Filmic:'Filmic',Raw:'原始'
};
const catalog=processRenderAppearance({operation:'catalog'});
const agx=catalog.looks,neutral=agx.slice(0,1);
export const renderLooks=transform=>transform==='AgX'?agx:neutral;
export const renderAppearanceDefaults=Object.freeze({viewTransform:'AgX',look:'None',exposure:0,gamma:1});
export const renderAppearanceLimits=Object.freeze(catalog.limits);

export const checkRenderAppearance=value=>processRenderAppearance({
  operation:'check',value,keys:Object.keys(value??{})
});
export const matchesRenderAppearance=(expected,actual)=>processRenderAppearance({
  operation:'match',expected:expected||null,actual
});
export const displayParameters=({exposure,gamma,look})=>renderDisplayParameters(exposure,gamma,agx.indexOf(look));
