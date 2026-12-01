import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {ROOT} from '../store.mjs';

const execute=promisify(execFile);

export async function stageReleaseDemo(workspace,executable){
  try{
    const {stdout}=await execute(executable,['stage-release-demo',ROOT,workspace,new Date().toISOString()],
      {windowsHide:true,timeout:180000});
    return JSON.parse(stdout);
  }catch(error){throw Error(error.stderr?.trim()||'无法暂存示例工程',{cause:error});}
}
