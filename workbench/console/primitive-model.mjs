import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {paintToolsExecutable} from './paint-tools.mjs';
import {modelTemplates} from './public/model-templates.mjs';

const execute=promisify(execFile);

export async function primitiveGlb(kind,metric=true,options={}){
  if(!Object.hasOwn(modelTemplates,kind))throw Error('不支持的模型模板');
  const args=options.segments!=null||options.scale!=null?
    ['sized-primitive-glb',kind,modelTemplates[kind],String(options.segments??48),String(options.scale??1)]:
    ['primitive-glb',kind,modelTemplates[kind],...metric?['--metric-uv']:[]];
  const {stdout}=await execute(paintToolsExecutable(),args,{
    encoding:'buffer',windowsHide:true,timeout:20000,maxBuffer:2*1024*1024
  });
  return stdout;
}

const registrations=new Map();
async function registerPrimitive(kind){
  const {DATA}=await import('./store.mjs');
  const {stdout}=await execute(paintToolsExecutable(),['register-primitive',DATA,kind,kind==='empty'?'空场景':modelTemplates[kind],'--owned'],
    {windowsHide:true,timeout:180000}).catch(error=>{throw Error(error.stderr?.trim()||'无法登记模型模板');});
  return JSON.parse(stdout);
}

export function primitiveRegistration(kind){
  if(!registrations.has(kind))
    registrations.set(kind,registerPrimitive(kind).finally(()=>registrations.delete(kind)));
  return registrations.get(kind);
}
