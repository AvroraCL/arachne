import {APP_VERSION} from '../public/app-version.mjs';
import {compare,ensure} from '../update-format.mjs';

// Protocol capabilities describe the host. They never grant project access.
export const capabilities=['aep-1','zip-1','zip-2','animation.clips','animation.bone','animation.shape','animation.batch','file.input','parameters.selectors','preview.token','mesh.page','mesh.patch'];
export function compatibility(req){
  if(req===undefined)return [];
  ensure(req&&typeof req==='object'&&!Array.isArray(req)&&
    Object.keys(req).every(k=>['minVersion','platforms','capabilities'].includes(k)),'插件兼容性声明无效');
  const issues=[];
  if(req.minVersion!==undefined&&compare(APP_VERSION,req.minVersion)<0)issues.push('需要 Arachne '+req.minVersion+' 或更高版本');
  const {platforms,capabilities:needs=[]}=req;
  if(platforms!==undefined){
    ensure(Array.isArray(platforms)&&platforms.length&&platforms.every(v=>typeof v==='string'&&/^(darwin|linux|win32)(-x64|-arm64)?$/.test(v)),'插件平台声明无效');
    if(!platforms.includes(process.platform)&&!platforms.includes(process.platform+'-'+process.arch))
      issues.push('仅支持 '+platforms.join(', '));
  }
  ensure(Array.isArray(needs)&&needs.length<=64&&needs.every(v=>typeof v==='string'&&/^[a-z][a-z0-9.-]{0,63}$/.test(v)),'插件能力声明无效');
  for(const name of needs)if(!capabilities.includes(name))issues.push('缺少宿主能力 '+name);
  return issues;
}
export function requireCompatible(meta){
  const issues=compatibility(meta.requires);
  if(issues.length)throw Object.assign(Error(issues.join('，')),{code:'incompatible_plugin'});
}
