import fs from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';

// Windows may still have a transient handle open on a just-staged desktop.
export async function publishDirectory(source,destination){
  for(let attempt=0;;attempt++){
    try{return await fs.rename(source,destination);}
    catch(e){
      if(process.platform!=='win32'||attempt>=18||!['EPERM','EBUSY','EACCES'].includes(e.code))throw e;
      if(await fs.lstat(destination).then(()=>true,()=>false))throw e;
      await delay(Math.min(100*(attempt+1),1200));
    }
  }
}
