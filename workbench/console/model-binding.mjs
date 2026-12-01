import {execFile} from 'node:child_process';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {paintToolsExecutable} from './paint-tools.mjs';
import {bindModelSteps,modelHistoryFingerprint,validateModelStateGeometry} from './public/uv-selection-geometry.mjs';
export const modelFingerprint=doc=>doc.modeling?modelHistoryFingerprint(doc.modeling):null;
export const nativeModelSteps=bindModelSteps;
export function validateModelState(state,{pendingBinding=false}={}){
  validateModelStateGeometry(state,pendingBinding);
  return state;
}

const execute=promisify(execFile);

async function runModelTool(args,request,signal){
  signal?.throwIfAborted();
  const input=request===undefined?null:JSON.stringify(request);
  const task=execute(paintToolsExecutable(),args,{encoding:'buffer',windowsHide:true,maxBuffer:Infinity,signal});
  const writing=input===null?Promise.resolve():pipeline(Readable.from([input]),task.child.stdin);
  const [result,sent]=await Promise.allSettled([task,writing]);
  signal?.throwIfAborted();
  if(result.status==='rejected')throw Error(result.reason.stderr?.toString('utf8').trim()||'无法读取登记模型',{cause:result.reason});
  if(sent.status==='rejected')throw Error('无法提交建模请求',{cause:sent.reason});
  return result.value.stdout;
}

export const readModelMetadata=file=>runModelTool(['read-model-metadata',file]);

export async function readLegacyMigrationHistory(folder,history,signal){
  return JSON.parse(await runModelTool(['read-legacy-migration-history',folder],history,signal));
}

export async function inspectRenderSceneFile(file,sourceSha256){
  return JSON.parse(await runModelTool(['inspect-render-scene',file,sourceSha256]));
}

export async function verifyRegisteredViewport(file,sourceSha256,signal){
  const bytes=await runModelTool(['verify-registered-viewport',file,sourceSha256],undefined,signal);
  return JSON.parse(bytes);
}

export async function readViewportManifestFiles(file,bundle){
  const args=bundle?['viewport-manifest-files',file,bundle]:['viewport-manifest-files',file];
  return JSON.parse(await runModelTool(args));
}

export async function bindModelFile(source,modeling){
  return JSON.parse(await runModelTool(['bind-model-file'],{...source,modeling}));
}
