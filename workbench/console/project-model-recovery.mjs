// The caller resolves the selected snapshot on the server. The request cannot
// supply model paths, file digests or a destination for the repaired copy.
import path from 'node:path';
import {DATA,currentProjectRevision,forkProject} from './store.mjs';
import {resolveSource} from './workspace-paths.mjs';
import {recoverRegisteredModel,verifyFileBatch} from './file-fingerprint.mjs';
import {publishWithRegistration} from './model-registration.mjs';

export async function recoverProjectCopy(id,snapshot,{checkModel,repair,revision}={}){
  if(snapshot.id!==id||snapshot.workflowType!=='pbr_paint')throw Error('无法恢复此工程');
  const source=resolveSource(snapshot.source);
  const assertCurrent=()=>{
    if(revision!==undefined&&currentProjectRevision(id)!==revision)throw Object.assign(Error('工程已修改，请重新检查模型'),{status:409});
  };
  if(checkModel===true){
    const version=currentProjectRevision(id);
    const report=await recoverRegisteredModel(DATA,source);
    return {...report,revision:version};
  }
  const create=async registration=>{
    const name=(snapshot.name||'工程').slice(0,72)+' (恢复副本)';
    const restored=await forkProject(id,{...snapshot,source:registration},name,{copyPaintAssets:true,prepareAssets:async()=>{
      const checks=Object.entries(registration.files).map(([file,sha256])=>({file,sha256,changed:'登记输入已改变：'+path.basename(file)}));
      try{await verifyFileBatch(checks);}
      catch(error){throw Error(error.message+'。请先检查模型或打开完好的 .arcd 工程包');}
      assertCurrent();
    }});
    return {id:restored.id,name:restored.name};
  };
  if(repair===undefined)return create(source);
  if(typeof repair!=='string'||!Number.isSafeInteger(revision))throw Error('请先检查模型');
  assertCurrent();
  const {folder,value}=await recoverRegisteredModel(DATA,source,repair);
  return publishWithRegistration(folder,()=>create({...source,...value.source}));
}
