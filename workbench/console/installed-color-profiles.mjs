import {constants as bufferLimits} from 'node:buffer';
import {execFile} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {paintToolsExecutable} from './paint-tools.mjs';
import {outputProfileLimit} from './public/image-output-profile.mjs';

const run=promisify(execFile);
const unavailable=message=>Object.assign(Error(message),{status:404});

export function systemProfileFolders(){
  if(process.platform==='darwin')return [
    ['个人',path.join(os.homedir(),'Library/ColorSync/Profiles')],
    ['本机','/Library/ColorSync/Profiles'],['系统','/System/Library/ColorSync/Profiles']
  ];
  if(process.platform==='win32')return [['系统',path.join(process.env.SystemRoot||'C:\\Windows','System32','spool','drivers','color')]];
  return [];
}

export function installedProfileCatalog(folders=systemProfileFolders()){
  let listed=new Map();
  async function list(){
    const args=folders.flatMap(([group,root])=>[group,path.normalize(root)]);
    const {stdout}=await run(paintToolsExecutable(),['list-installed-icc',...args],{
      windowsHide:true,maxBuffer:bufferLimits.MAX_STRING_LENGTH
    });
    const next=new Map();
    const choices=JSON.parse(stdout).map(({path:filename,...choice})=>{
      next.set(choice.id,filename);
      return choice;
    });
    listed=next;
    return choices.sort((a,b)=>a.name.localeCompare(b.name,'zh-Hans',{numeric:true}));
  }
  async function read(id){
    const filename=listed.get(id);
    if(!filename)throw unavailable('本机配置已变化，请重新打开配置列表');
    try{
      const {stdout}=await run(paintToolsExecutable(),['read-installed-icc',filename],{
        windowsHide:true,encoding:'buffer',maxBuffer:outputProfileLimit
      });
      return stdout;
    }catch(error){
      if(error.code===4)throw unavailable('此本机配置已移动或无法读取，请重新选择');
      if(typeof error.code==='number'&&error.stderr?.length)throw Error(error.stderr.toString('utf8').trim());
      throw error;
    }
  }
  return {list,read};
}
