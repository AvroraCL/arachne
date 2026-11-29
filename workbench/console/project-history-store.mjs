import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {portableSource,resolveSource} from './workspace-paths.mjs';
import {changedGlbSource,describePaintChange,paintHistoryEntries} from './public/paint-history-state.mjs';
import {callProjectKernel} from './project-transaction.mjs';

const limit=50;
const directions=['undo','redo'];
const actions={readIndex:0,append:1,target:2,travel:3,list:4,prune:5,hash:6,compress:7,decompress:8};
const empty=()=>({version:2,undo:[],redo:[]});
const snapshotFolder=folder=>path.join(folder,'history-snapshots');
const snapshotFile=(folder,hash)=>path.join(snapshotFolder(folder),hash+'.json.gz');
const invalid=()=>Object.assign(Error('工程历史记录无法读取，已保存的工程内容仍可打开'),{status:422,code:'EINVALIDHISTORY'});
const parse=bytes=>JSON.parse(bytes.toString('utf8'));
function useKernel(action,input,consume=parse){
  const result=callProjectKernel('history_call',actions[action],input,consume);
  if(result===undefined)throw invalid();
  return result;
}
const indexOperation=(action,arguments_)=>useKernel(action,Buffer.from(JSON.stringify(arguments_)));

function readIndex(folder){
  let bytes;
  try{bytes=fs.readFileSync(path.join(folder,'history.json'));}
  catch(error){if(error.code==='ENOENT')return empty();throw error;}
  return useKernel('readIndex',bytes);
}

function saveSnapshot(folder,project){
  const {revision,updated,strokeSaveReceipts,...content}=project;
  content.source=portableSource(content.source);
  const json=Buffer.from(JSON.stringify(content));
  const hash=useKernel('hash',json,bytes=>bytes.toString('ascii')),file=snapshotFile(folder,hash);
  if(fs.existsSync(file))return hash;
  fs.mkdirSync(snapshotFolder(folder),{recursive:true});
  const temporary=file+'.'+randomUUID()+'.tmp';
  try{
    useKernel('compress',json,bytes=>{
      fs.writeFileSync(temporary,bytes,{flag:'wx',flush:true});
      return true;
    });
    fs.renameSync(temporary,file);
  }finally{fs.rmSync(temporary,{force:true});}
  return hash;
}

function loadSnapshot(folder,entry){
  try{
    const bytes=fs.readFileSync(snapshotFile(folder,entry.hash));
    return useKernel('decompress',Buffer.concat([Buffer.from(entry.hash,'ascii'),bytes]));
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
      const change=direction==='undo'?describePaintChange(state,neighbor):describePaintChange(neighbor,state);
      return {hash:saveSnapshot(folder,state),...change};
    });
  }
  return next;
}

export function appendProjectHistory(folder,before,after){
  const index=migrate(folder,readIndex(folder),before);
  const entry={hash:saveSnapshot(folder,before),...describePaintChange(before,after)};
  return indexOperation('append',[index,entry]);
}

export function storedProjectHistory(index){
  return {version:2,undo:[],redo:[],snapshots:{undo:index.undo,redo:index.redo}};
}

export function listProjectHistory(folder,current){
  const index=readIndex(folder);
  if(index.version!==2)return paintHistoryEntries(current,index);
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
  restored.source=changedGlbSource(restored.source,current.source)?resolveSource(restored.source):structuredClone(current.source);
  const hash=saveSnapshot(folder,current);
  return {restored,index:indexOperation('travel',[index,direction,target.start,hash])};
}

export function pruneHistorySnapshots(folder,index){
  const store=snapshotFolder(folder);
  try{
    for(const name of indexOperation('prune',[index,fs.readdirSync(store)]))fs.unlinkSync(path.join(store,name));
  }catch(error){if(error.code!=='ENOENT')console.warn('无法清理已移出撤销历史的快照',error.code);}
}
