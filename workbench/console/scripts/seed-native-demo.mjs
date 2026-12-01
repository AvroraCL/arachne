import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {ROOT,atomic,projectDir} from '../store.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';

const execute=promisify(execFile);
const exists=file=>fs.access(file).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});

export async function nativeDemoTemplate(executable=paintToolsExecutable()){
  try{
    const {stdout}=await execute(executable,['seed-native-demo',ROOT,new Date().toISOString()],
      {windowsHide:true,timeout:180000});
    return JSON.parse(stdout);
  }catch(error){throw Error(error.stderr?.trim()||'无法准备原生示例模型',{cause:error});}
}

if(import.meta.main){
  const document=await nativeDemoTemplate(),folder=projectDir(document.id);
  if(!await exists(path.join(folder,'project.json'))){
    atomic(path.join(folder,'history.json'),{undo:[],redo:[]});
    atomic(path.join(folder,'project.json'),document);
  }
  console.log('原生 GLB 示例模型已就绪。');
}
