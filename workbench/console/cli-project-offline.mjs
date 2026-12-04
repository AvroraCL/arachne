// Called while the native CLI owns the same process lock as the workbench.
import fs from 'node:fs/promises';
import path from 'node:path';
import {DATA,read} from './store.mjs';
import {restorePaint} from './paint.mjs';
import {editRegisteredParts} from './cli-part-edit.mjs';
let text='';
for await(const chunk of process.stdin)text+=chunk;
const request=JSON.parse(text);
if(request.archive){
  const dir=await fs.mkdtemp(path.join(DATA,'.open-project-'));
  try{
    const {id,name,revision}=await restorePaint(request.archive,dir);
    console.log(JSON.stringify({id,name,revision}));
  }finally{await fs.rm(dir,{recursive:true,force:true})}
}else{
  console.log(JSON.stringify(await editRegisteredParts(read(request.id),request.edit)));
}
