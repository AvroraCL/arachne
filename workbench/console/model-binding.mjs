import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {bindModelSteps} from './public/uv-selection-geometry.mjs';
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const modelFingerprint=doc=>doc.modeling?.steps?.length?digest(doc.modeling):null;
const invalid=()=>{throw Error('建模命令或模型绑定无效');};
export const nativeModelSteps=bindModelSteps;
export function validateModelState(state,{pendingBinding=false}={}){
  const needsBinding=pendingBinding&&state?.nativeSteps===undefined;
  if(Buffer.byteLength(JSON.stringify(state)||'')>8*1024*1024)invalid();
  if(!state||![1,2].includes(state.version)||!/^[a-f0-9]{32}$/.test(state.binding)||
    !/^[a-f0-9]{64}$/.test(state.modelSha256)||!Array.isArray(state.steps)||state.steps.length>2000||
    !needsBinding&&(!Array.isArray(state.nativeSteps)||state.nativeSteps.length!==state.steps.length))invalid();
  for(let i=0;i<state.steps.length;i++){
    const step=state.steps[i],native=state.nativeSteps?.[i];
    if(!Array.isArray(step?.targets)||!step.targets.length||step.targets.length>4096||
       !needsBinding&&(!Array.isArray(native?.targets)||native.targets.length>4096||!native.targets.length))invalid();
    const positions=step.type==='vertexPositions';
    if(positions){
      if(state.version!==2||step.matrix!==undefined||native&&(native.type!==step.type||native.matrix!==undefined))invalid();
    }else{
      const m=step.matrix;
      if(step.type!==undefined||native?.type!==undefined||!Array.isArray(m)||m.length!==16||
         m.some(n=>!Number.isFinite(n)||Math.abs(n)>1e6)||m[3]!==0||m[7]!==0||m[11]!==0||m[15]!==1||
         native&&JSON.stringify(native.matrix)!==JSON.stringify(m))invalid();
      const det=m[0]*(m[5]*m[10]-m[6]*m[9])-m[4]*(m[1]*m[10]-m[2]*m[9])+m[8]*(m[1]*m[6]-m[2]*m[5]);
      if(Math.abs(det)<1e-10)invalid();
    }
    const nativeTargets=native?.targets||[];
    for(const target of [...step.targets,...nativeTargets]){
      if(!target||typeof target!=='object')invalid();
      if((positions||target.vertices!==undefined)&&(!Array.isArray(target.vertices)||!target.vertices.length||target.vertices.length>1e6||
         target.vertices.some(n=>!Number.isSafeInteger(n)||n<0)))invalid();
      if(positions&&(!Array.isArray(target.positions)||target.positions.length!==target.vertices.length*3||
         target.positions.some(n=>!Number.isFinite(n)||Math.fround(n)!==n||Math.abs(n)>1e9)))invalid();
      if(!positions&&target.positions!==undefined)invalid();
    }
    const selected=new Set();
    for(const target of step.targets){
      const object=target.id!==undefined,key=object?'object:'+target.id:'mesh:'+target.mesh;
      if(selected.has(key)||Object.keys(target).some(key=>!(object?['id']:positions?['mesh','vertices','positions']:['mesh','vertices']).includes(key))||
         (object?positions||!Number.isSafeInteger(target.id)||target.id<0:
          !Number.isSafeInteger(target.mesh)||target.mesh<0||!target.vertices)||
         target.vertices&&new Set(target.vertices).size!==target.vertices.length)invalid();
      selected.add(key);
    }
    for(const target of nativeTargets)if(typeof target.object!=='string'||!target.object||target.object.length>256)invalid();
  }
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
    const header=read(20),length=header.readUInt32LE(12),size=fs.fstatSync(fd).size;
    if(header.toString('ascii',0,4)!=='glTF'||header.readUInt32LE(4)!==2||header.readUInt32LE(8)!==size||
      header.toString('ascii',16,20)!=='JSON'||length%4||length>size-28)
      throw Error('登记模型不是有效的 GLB 2.0');
    return read(length);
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
