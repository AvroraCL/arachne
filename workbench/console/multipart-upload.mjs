import {execFile} from 'node:child_process';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {paintToolsExecutable} from './paint-tools.mjs';

const execute=promisify(execFile);

export async function stageMultipartUpload(parts,directory,contentType,kind,fileLimit,formatError){
  const task=execute(paintToolsExecutable(),['stage-multipart-upload',directory,contentType,kind,String(fileLimit)],
    {windowsHide:true,maxBuffer:16*1024*1024});
  const [sent,staged]=await Promise.allSettled([pipeline(parts,task.child.stdin),task]);
  if(sent.status==='rejected'&&sent.reason.status===413)throw sent.reason;
  if(staged.status==='rejected')
    throw Error('无法暂存上传文件：'+(staged.reason.stderr?.trim()||staged.reason.message),{cause:staged.reason});
  if(sent.status==='rejected')throw sent.reason;
  const files=JSON.parse(staged.value.stdout);
  if(!files)throw Error(formatError);
  return files;
}
