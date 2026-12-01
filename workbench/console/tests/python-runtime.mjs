import {execFileSync} from 'node:child_process';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {existsSync} from 'node:fs';
import path from 'node:path';

export const windowsVenv=path.resolve(import.meta.dirname,'../../../.venv');
export const windowsVenvPython=path.join(windowsVenv,'Scripts','python.exe');

export function pythonExecutable(){
  if(process.env.ARACHNE_PYTHON)return process.env.ARACHNE_PYTHON;
  if(process.platform==='win32')return existsSync(windowsVenvPython)?windowsVenvPython:'python.exe';
  return 'python3';
}

export function blenderExecutable(env=process.env,platform=process.platform){
  return JSON.parse(execFileSync(paintToolsExecutable(),['resolve-blender',platform],{env,encoding:'utf8',windowsHide:true}));
}

export function blenderScriptArgs(script,args,{factory=true}={}){
  return ['--background',...(factory?['--factory-startup']:[]),'--disable-autoexec','--python-exit-code','1',
    '--python-expr','import sys; sys.dont_write_bytecode = True','--python',script,'--',...args];
}
