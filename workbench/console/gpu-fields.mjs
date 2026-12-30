// Host-owned, bounded binary transport. No plugin-provided shader or paths.
import {execFile} from 'node:child_process';
import {paintToolsExecutable} from './paint-tools.mjs';

export async function computeFields({field,rows},signal){
  signal?.throwIfAborted();
  if(!Array.isArray(field)||field.length>128||!Array.isArray(rows)||!rows.length||rows.length>1800000)
    throw Error('属性场或采样数量超限');
  const graph=Buffer.from(JSON.stringify(field));
  if(graph.length>65536)throw Error('属性场描述超过 64 KiB');
  const points=new Float64Array(rows.length*9);
  for(let i=0;i<rows.length;i++){
    const row=rows[i];
    if(!Array.isArray(row)||row.length!==9||!row.every(Number.isFinite))throw Error('属性场每个采样需要 9 个有限数值');
    points.set(row,i*9);
  }
  const header=Buffer.alloc(8);
  header.writeUInt32LE(graph.length);
  header.writeUInt32LE(rows.length,4);
  const length=1+rows.length*8;
  const data=await new Promise((resolve,reject)=>{
    const child=execFile(paintToolsExecutable(),['gpu-fields'],{
      encoding:'buffer',timeout:30000,windowsHide:true,maxBuffer:Math.max(65536,length),signal
    },(err,stdout,stderr)=>err?reject(Error(stderr?.toString().trim()||'属性场计算失败')):resolve(stdout));
    child.stdin.on('error',()=>{}); // close/error is reported by execFile
    child.stdin.write(header);
    child.stdin.write(graph);
    child.stdin.end(Buffer.from(points.buffer));
  });
  signal?.throwIfAborted();
  if(data.length!==length||data[0]>1)throw Error('属性场回执不完整');
  const values=new Float64Array(rows.length);
  data.copy(Buffer.from(values.buffer),0,1);
  return {backend:data[0]?'gpu':'cpu',values};
}
