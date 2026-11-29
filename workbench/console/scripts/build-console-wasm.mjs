import {execFileSync} from 'node:child_process';
import {chmod,copyFile,rename,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';

const workbench=path.resolve(import.meta.dirname,'..');
const source=path.join(workbench,'native-paint');
const build=path.join(source,'target');

export async function buildConsoleWasm(crate,filename){
  const output=path.join(workbench,'public',filename);
  const temporary=output+'.'+randomUUID()+'.tmp';
  const env={...process.env};
  if(env.ARACHNE_RUSTC)env.RUSTC=env.ARACHNE_RUSTC;
  try{
    execFileSync('cargo',['rustc','--manifest-path',path.join(source,'Cargo.toml'),
      '--package',crate,'--target','wasm32-unknown-unknown','--target-dir',build,
      '--locked','--release','--','-C','strip=symbols'],{env,stdio:'inherit',windowsHide:true});
    await copyFile(path.join(build,'wasm32-unknown-unknown','release',crate+'.wasm'),temporary);
    await chmod(temporary,0o644);
    await rename(temporary,output);
  }finally{await rm(temporary,{force:true});}
}
