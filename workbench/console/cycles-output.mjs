import {execFile,spawnSync} from 'node:child_process';
import {promisify} from 'node:util';
import {paintToolsExecutable} from './paint-tools.mjs';
import {exrSpaces} from './public/render-exr-color.mjs';
import {renderPassChannels} from './public/cycles-render-passes.mjs';

const pngSignature=Buffer.from([137,80,78,71,13,10,26,10]);
export const pngSizeIs=(bytes,width,height)=>bytes.length>=24&&bytes.subarray(0,8).equals(pngSignature)&&
  bytes.toString('ascii',12,16)==='IHDR'&&bytes.readUInt32BE(16)===width&&bytes.readUInt32BE(20)===height;

const execute=promisify(execFile);

function exrArguments(file,width,height,bitDepth,channels,{compressionType=3,exrSpace,fingerprint=false,output}={}){
  const color=exrSpace===undefined?undefined:{id:exrSpace,primaries:exrSpaces[exrSpace].primaries};
  const settings={width,height,bitDepth,channels,compression:compressionType,color,fingerprint};
  return ['check-render-exr',file,JSON.stringify(settings),...(output?[output]:[])];
}

export function exrMatches(file,width,height,bitDepth,channels,options){
  const result=spawnSync(paintToolsExecutable(),exrArguments(file,width,height,bitDepth,channels,options),
    {encoding:'utf8',windowsHide:true});
  if(result.error)throw result.error;
  if(result.status!==0)throw Error(result.stderr?.trim()||'无法校验 OpenEXR');
  return JSON.parse(result.stdout).valid;
}

export async function verifyRenderExr(file,width,height,bitDepth,channels,{signal,...options}={}){
  signal?.throwIfAborted();
  const {stdout}=await execute(paintToolsExecutable(),
    exrArguments(file,width,height,bitDepth,channels,{...options,fingerprint:true}),{signal,windowsHide:true});
  const {valid,sha256}=JSON.parse(stdout);
  if(!valid)return null;
  if(!/^[a-f0-9]{64}$/.test(sha256))throw Error('无法核对 OpenEXR 的文件指纹');
  return sha256;
}

export async function validateCyclesOutput(folder,settings,cycles,region=null,{signal,frameInput}={}){
  signal?.throwIfAborted();
  const passes=settings.renderPasses||[];
  const request={resolution:region?.output||[settings.width,settings.height],format:settings.fileFormat??'PNG',
    passes,passChannels:passes.length?renderPassChannels(passes):[]};
  if(!frameInput){
    const {resolution,render_effective,output,passes}=cycles;
    request.report={resolution,render_effective,output,passes};
  }
  const {stdout}=await execute(paintToolsExecutable(),
    ['verify-cycles-outputs',folder,JSON.stringify(request),...(frameInput?[frameInput]:[])],{signal,windowsHide:true}).catch(error=>{
    signal?.throwIfAborted();
    throw Error(error.stderr?.trim()||'无法核对 Cycles 输出',{cause:error});
  });
  return JSON.parse(stdout);
}
