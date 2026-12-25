import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {paintToolsExecutable} from './paint-tools.mjs';
import {normalizeDesktopPreferences} from './public/uv-selection-geometry.mjs';

const run=promisify(execFile);
const mib=bytes=>Math.floor(bytes/1024**2);
function host(){
  const ram=Math.min(os.totalmem(),process.constrainedMemory?.()||Infinity);
  const free=Math.min(os.freemem(),process.availableMemory?.()??Infinity);
  return {ram:mib(ram),free:mib(free),cores:os.availableParallelism()};
}
export function previewBudget(studio){
  return normalizeDesktopPreferences('resource-budget',{device:host(),studio});
}

// All editor tabs share one probe. No GPU driver is needed to start the service.
let inventory,expires=0;
async function adapters(){
  try{
    const {stdout}=await run(paintToolsExecutable(),['resource-device'],{
      windowsHide:true,timeout:2500,maxBuffer:65536
    });
    const cards=JSON.parse(stdout).adapters;
    return cards.filter((card,i)=>cards.findIndex(other=>other.name===card.name&&
      other.vram===card.vram&&other.budget===card.budget&&other.shared===card.shared)===i);
  }catch{return [];}
}
export async function resourceDevice(){
  if(!inventory||Date.now()>=expires){
    expires=Date.now()+29000;
    inventory=adapters();
  }
  return {...host(),adapters:await inventory};
}
