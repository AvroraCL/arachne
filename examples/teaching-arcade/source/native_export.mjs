/* Native model-glb worker wrapper. No external mesh construction.
   ARACHNE_CONSOLE is path to the checkout's workbench/console directory.
   ARACHNE_DATA_DIR and ARACHNE_PAINT_KERNEL locate the native project/kernel. */
import fs from 'node:fs/promises';import path from 'node:path';
import os from 'node:os';import {pathToFileURL} from 'node:url';
const consoleDir=process.env.ARACHNE_CONSOLE||'/tmp/arcade-arachne/workbench/console';
const {read}=await import(pathToFileURL(path.join(consoleDir,'store.mjs')));
const {writeModelGlb}=await import(pathToFileURL(path.join(consoleDir,'paint.mjs')));
const [id,revision,destination]=process.argv.slice(2), folder=await fs.mkdtemp(path.join(os.tmpdir(),'arcade-native-export-'));
try{
 const doc=read(id);if(doc.revision!==Number(revision))throw Error('revision mismatch');
 const model=await writeModelGlb(doc,{revision:Number(revision)},folder,new AbortController().signal);
 await fs.copyFile(model,destination);console.log(JSON.stringify({id,revision,output:destination}));
}finally{await fs.rm(folder,{force:true,recursive:true});}
