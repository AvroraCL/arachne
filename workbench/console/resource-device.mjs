import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {paintToolsExecutable} from './paint-tools.mjs';
import {normalizeDesktopPreferences} from './public/uv-selection-geometry.mjs';

const run=promisify(execFile);
const mib=bytes=>Math.floor(bytes/1024**2);
// A process or container limit always wins over the host page-cache estimate.
export function memoryDevice({total,free,available,constrained,platform}){
  const ram=Math.min(total,constrained||Infinity);
  const idle=Math.min(free,available??Infinity,ram);
  const device={ram:mib(ram),free:mib(idle)};
  if(constrained===0&&(platform==='darwin'||platform==='linux')&&available>idle&&available<=ram){
    device.available=mib(available);
  }
  return device;
}
function host(){
  const memory=memoryDevice({total:os.totalmem(),free:os.freemem(),platform:process.platform,
    constrained:process.constrainedMemory?.(),available:process.availableMemory?.()});
  return {...memory,cores:os.availableParallelism()};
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
