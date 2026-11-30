import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {bindModelSteps,registeredGlbJsonSize,validateModelStateGeometry} from './public/uv-selection-geometry.mjs';
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const modelFingerprint=doc=>doc.modeling?.steps?.length?digest(doc.modeling):null;
export const nativeModelSteps=bindModelSteps;
export function validateModelState(state,{pendingBinding=false}={}){
  validateModelStateGeometry(state,pendingBinding);
  return state;
}

export function readModelMetadata(file){
  const fd=fs.openSync(file,'r');
  try{
    function read(length){
      const buffer=Buffer.allocUnsafe(length);
      for(let offset=0;offset<length;){
        const bytes=fs.readSync(fd,buffer,offset,length-offset,null);
        if(!bytes)throw Error('登记 GLB 场景描述不完整');
        offset+=bytes;
      }
      return buffer;
    }
    return read(registeredGlbJsonSize(read(20),fs.fstatSync(fd).size));
  }finally{fs.closeSync(fd);}
}

export function verifyModelStepTargets(file,modeling){
  const folder=path.dirname(file);
  let topology;
  if(modeling.steps.some(step=>step.targets.some(target=>target.mesh!==undefined))){
    const registered=path.join(folder,'topology.json');
    if(fs.existsSync(registered))topology=fs.readFileSync(registered);
    else for(const name of fs.readdirSync(folder).filter(name=>/^topology-[a-f0-9]+\.json$/.test(name))){
      const bytes=fs.readFileSync(path.join(folder,name));
      if(JSON.parse(bytes.toString('utf8')).modelSha256===modeling.modelSha256){topology=bytes;break;}
    }
  }
  const expected=nativeModelSteps(readModelMetadata(file),modeling.steps,topology,modeling.modelSha256);
  if(modeling.nativeSteps!==undefined&&JSON.stringify(expected)!==JSON.stringify(modeling.nativeSteps))
    throw Error('建模步骤与网格目标或共享顶点的对应关系不一致');
  return expected;
}
