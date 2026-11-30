import fs from 'node:fs';
import path from 'node:path';
import {portableSource,resolveSource} from './workspace-paths.mjs';
import {imageAdjustments} from './public/image-adjustments.mjs';
import {callProjectFileKernel,callProjectKernel} from './project-transaction.mjs';

const limit=50;
const directions=['undo','redo'];
const actions={readIndex:0,append:1,target:2,travel:3,list:4,prune:5,saveSnapshot:6,loadSnapshot:7,
  makeEntry:8,describe:9,changedGlb:10};
const adjustments=Object.fromEntries(Object.entries(imageAdjustments).map(([key,{label,filter}])=>[key,{label,filter:!!filter}]));
const empty=()=>({version:2,undo:[],redo:[]});
const snapshotFolder=folder=>path.join(folder,'history-snapshots');
const invalid=()=>Object.assign(Error('工程历史记录无法读取，已保存的工程内容仍可打开'),{status:422,code:'EINVALIDHISTORY'});
const parse=bytes=>JSON.parse(bytes.toString('utf8'));
function useKernel(action,input,consume=parse,folder){
  const args=['history_call',actions[action],input,consume];
  const result=folder===undefined?callProjectKernel(...args):callProjectFileKernel(folder,...args);
  if(result===undefined)throw invalid();
  return result;
}
const encode=arguments_=>Buffer.from(JSON.stringify(arguments_));
const indexOperation=(action,arguments_)=>useKernel(action,encode(arguments_));

function readIndex(folder){
  return useKernel('readIndex',Buffer.alloc(0),parse,folder);
}

const portable=project=>({...project,source:portableSource(project.source)});
const comparisonFields=({source,modeling,paint})=>({source,modeling,paint});
function comparison(before,after){
  const blocks=new Map();
  return JSON.stringify([comparisonFields(before),comparisonFields(after),adjustments],(key,value)=>{
    if(key!=='strokeBlock'||typeof value!=='string')return value;
    // Labels compare brush history but never decode its compressed payload.
    // The same payload in either revision gets the same local number.
    if(!blocks.has(value))blocks.set(value,blocks.size+1);
    return blocks.get(value);
  });
}
function entryRequest(project,neighbor,reverse=false,index){
  const head=index===undefined?'':`[${JSON.stringify(index)},`;
  const tail=index===undefined?'':']';
  return [Buffer.from(head+'{"snapshot":'),encode(portable(project)),
    Buffer.from(`,"comparison":${comparison(project,neighbor)},"reverse":${reverse}}`+tail)];
}
const saveSnapshot=(folder,project)=>useKernel('saveSnapshot',encode(portable(project)),bytes=>bytes.toString('ascii'),folder);

function loadSnapshot(folder,entry){
  try{
    return useKernel('loadSnapshot',Buffer.from(entry.hash,'ascii'),parse,folder);
  }catch(error){
    if(error.code==='EINVALIDHISTORY')throw error;
    if(error instanceof SyntaxError||error.code==='ENOENT')throw invalid();
    throw error;
  }
}

function migrate(folder,index,current){
  if(index.version===2)return index;
  const next=empty();
  for(const direction of directions){
    const states=index[direction].slice(-limit);
    next[direction]=states.map((state,i)=>{
      if(state?.id!==current.id)throw invalid();
      const neighbor=states[i+1]??current;
      return useKernel('makeEntry',entryRequest(state,neighbor,direction==='redo'),parse,folder);
    });
  }
  return next;
}

export function appendProjectHistory(folder,before,after){
  const index=migrate(folder,readIndex(folder),before);
  return useKernel('append',entryRequest(before,after,false,index),parse,folder);
}

export function storedProjectHistory(index){
  return {version:2,undo:[],redo:[],snapshots:{undo:index.undo,redo:index.redo}};
}

export function listProjectHistory(folder,current){
  const index=readIndex(folder);
  if(index.version!==2){
    const entries=direction=>index[direction].slice(-limit).reverse().map((state,offset,states)=>{
      const neighbor=states[offset-1]??current;
      const [before,after]=direction==='undo'?[state,neighbor]:[neighbor,state];
      return {steps:offset+1,...useKernel('describe',Buffer.from(comparison(before,after)))};
    });
    return {revision:current.revision,undoCount:index.undo.length,redoCount:index.redo.length,
      undo:entries('undo'),redo:entries('redo')};
  }
  return {revision:current.revision,...indexOperation('list',index)};
}

export function restoreProjectHistory(folder,current,direction,steps=1){
  if(!directions.includes(direction)||!Number.isInteger(steps)||steps<1||steps>limit)throw Error('历史操作需要 1–50 个完整步骤');
  const prior=readIndex(folder);
  const target=indexOperation('target',[direction,steps,prior.undo.length,prior.redo.length]);
  if(!target)return null;
  if(target.error)throw Error(target.error);
  const index=migrate(folder,prior,current),entries=index[direction];
  const restored=loadSnapshot(folder,entries[target.start]);
  if(restored?.id!==current.id)throw invalid();
  const changed=indexOperation('changedGlb',[restored.source,current.source]);
  restored.source=changed?resolveSource(restored.source):structuredClone(current.source);
  const hash=saveSnapshot(folder,current);
  return {restored,index:indexOperation('travel',[index,direction,target.start,hash])};
}

export function pruneHistorySnapshots(folder,index){
  const store=snapshotFolder(folder);
  try{
    useKernel('prune',Buffer.from(JSON.stringify([index,fs.readdirSync(store)])),parse,folder);
  }catch(error){if(error.code!=='ENOENT')console.warn('无法清理已移出撤销历史的快照',error.code);}
}
