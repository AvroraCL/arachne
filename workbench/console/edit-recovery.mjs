import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {draftDelta,writeEditJournal,extendBrushJournal,readEditJournal} from './project-history-store.mjs';

const pattern=/^\d{13}-[a-f0-9]{32}\.(pending|saved)\.json$/;
function nextStem(folder){
  // Keep the newest recovery point after rapid saves or a clock correction
  // between sessions. Only the first edit of a burst needs a new stem.
  const latest=listEditJournals(folder)[0];
  const stamp=Math.max(Date.now(),latest?Number(latest.slice(0,13))+1:0);
  return stamp+'-'+randomUUID().replaceAll('-','');
}
function directory(folder,create=false){
  const dir=path.join(folder,'.edit-recovery');
  if(create&&!fs.existsSync(dir))fs.mkdirSync(dir,{mode:0o700});
  const stat=fs.lstatSync(dir,{throwIfNoEntry:false});
  if(stat&&!stat.isDirectory())throw Error('恢复目录无效');
  return stat?dir:null;
}

export function listEditJournals(folder,activeStem){
  const dir=directory(folder);
  if(!dir)return [];
  return fs.readdirSync(dir,{withFileTypes:true})
    .filter(f=>f.isFile()&&pattern.test(f.name)&&f.name.split('.')[0]!==activeStem)
    .map(f=>f.name.slice(0,-5)).sort().reverse();
}

export function restoreEdit(folder,id,key,activeStem){
  if(!listEditJournals(folder,activeStem).includes(key))throw Error('找不到所选编辑备份');
  return readEditJournal(folder,key,id);
}

// Each write replaces the entire outstanding burst. A background batch may
// advance the real draft at any time, so never replay relative to that draft.
export function recordEdit(folder,current,before,next,canBorrow,brush){
  const dir=directory(folder,true);
  const journal=current??{stem:nextStem(folder),expected:before.revision};
  if(current&&!current.original&&brush){
    const extended=extendBrushJournal(folder,journal.stem+'.pending',
      {expected:journal.expected,operation:{},...brush});
    // Legacy helpers or an unavailable prior record require the full image.
    if(extended)return journal;
  }
  const original=current?current.original:canBorrow?before:null;
  const delta=original?draftDelta(original,next):{retained:[],hdr:false,document:next};
  const base=path.join(dir,journal.stem+'.base.json');
  let copied=false;
  try{
    if(!current&&(delta.hdr||delta.retained.length)){
      const draft=path.join(folder,'project-draft.json');
      const source=fs.existsSync(draft)?draft:path.join(folder,'project.json');
      if(!fs.lstatSync(source).isFile())throw Error('恢复来源无效');
      fs.copyFileSync(source,base,fs.constants.COPYFILE_FICLONE|fs.constants.COPYFILE_EXCL);
      copied=true;
      if(!canBorrow())throw Error('恢复来源已改变');
    }
    const result=writeEditJournal(folder,journal.stem+'.pending',
      {expected:journal.expected,operation:{},...delta},journal.hash);
    if(result.base)Object.assign(journal,{original,hash:result.base});
    return journal;
  }catch(error){
    if(copied)fs.unlinkSync(base);
    throw error;
  }
}

// Only rotate completed records. A crash in another process may have left
// the only recoverable copy of an edit in a different pending record.
export function finishJournal(folder,{stem},count){
  const dir=directory(folder);
  fs.renameSync(path.join(dir,stem+'.pending.json'),path.join(dir,stem+'.saved.json'));
  const saved=listEditJournals(folder).filter(key=>key.endsWith('.saved'));
  for(const key of saved.slice(count)){
    fs.unlinkSync(path.join(dir,key+'.json'));
    fs.rmSync(path.join(dir,key.split('.')[0]+'.base.json'),{force:true});
  }
}
