import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {DATA} from './store.mjs';
import {describeGlbRegistration,registerGlb} from './model-registration.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {modelTemplates} from './public/model-templates.mjs';

const execute=promisify(execFile);

export async function primitiveGlb(kind){
  if(!Object.hasOwn(modelTemplates,kind))throw Error('不支持的模型模板');
  const {stdout}=await execute(paintToolsExecutable(),['primitive-glb',kind,modelTemplates[kind]],{
    encoding:'buffer',windowsHide:true,timeout:20000,maxBuffer:512*1024
  });
  return stdout;
}

const registrations=new Map();
async function registerPrimitive(kind){
  const glb=await primitiveGlb(kind),digest=createHash('sha256').update(glb).digest('hex');
  const id='builtin-'+kind+'-'+digest;
  const folder=path.join(DATA,'model-sources',id);
  try{
    const metadata=JSON.parse(await fs.readFile(path.join(folder,'metadata.json'),'utf8'));
    const document=await describeGlbRegistration(folder,id);
    if(metadata.input_sha256!==digest||metadata.source_sha256!==document.source.files[document.source.reviewSource])
      throw Error('模型模板的登记文件已改变');
    return document;
  }catch(error){
    if(error.code!=='ENOENT')throw error;
  }
  const scratch=await fs.mkdtemp(path.join(DATA,'.primitive-registration-'));
  try{
    const input=path.join(scratch,'model.glb');
    await fs.writeFile(input,glb);
    const {staging}=await registerGlb(input,scratch);
    const document=await describeGlbRegistration(folder,id,staging);
    await fs.mkdir(path.dirname(folder),{recursive:true});
    await fs.rename(staging,folder);
    return document;
  }finally{await fs.rm(scratch,{recursive:true,force:true});}
}

export function primitiveRegistration(kind){
  if(!registrations.has(kind))
    registrations.set(kind,registerPrimitive(kind).finally(()=>registrations.delete(kind)));
  return registrations.get(kind);
}
