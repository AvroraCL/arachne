import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
if(process.env.GITHUB_ACTIONS && process.env.GITHUB_REF==='refs/heads/qa/m01-windows-vulkan-f7cd9136'){
 const destination=path.join(process.env.RUNNER_TEMP,'arachne-screenshots','vulkan');
 fs.mkdirSync('evidence',{recursive:true});
 try{
  execFileSync('powershell',['-NoProfile','-Command','Get-CimInstance Win32_VideoController | Format-List Name,DriverVersion,AdapterRAM | Tee-Object evidence/host.txt;Get-CimInstance Win32_Processor | Format-List Name,NumberOfLogicalProcessors | Tee-Object -Append evidence/host.txt'],{stdio:'inherit'});
  for(const mode of ['freeze','hardware','compare'])execFileSync(process.execPath,['scripts/vk-m01.mjs',mode],{stdio:'inherit'});
  execFileSync('python',['scripts/vk-compare.py'],{stdio:'inherit'});
 }finally{
  fs.cpSync('evidence',destination,{recursive:true});
 }
}
