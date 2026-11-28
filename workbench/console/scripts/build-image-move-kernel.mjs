import {execFileSync} from 'node:child_process';
import {chmod,rename,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';

const workbench=path.resolve(import.meta.dirname,'..');
const target=path.resolve(process.argv[2]??path.join(workbench,'public','image-move-kernel.wasm'));
const temporary=target+'.'+randomUUID()+'.tmp';
try{
  execFileSync(process.env.ARACHNE_RUSTC||'rustc',[
    path.join(workbench,'native-paint','move_preview.rs'),'--crate-name','arachne_move_preview',
    '--target','wasm32-unknown-unknown','--crate-type','cdylib','--edition','2021',
    '-C','opt-level=3','-C','panic=abort','-C','strip=symbols',
    '-C','link-arg=-zstack-size=65536','-C','link-arg=--export=__heap_base','-o',temporary
  ],{stdio:'inherit',windowsHide:true});
  await chmod(temporary,0o644);
  await rename(temporary,target);
}finally{
  await rm(temporary,{force:true});
}
