import fs from 'node:fs/promises';
import path from 'node:path';

const root=path.resolve(import.meta.dirname,'../test-data/runs');

// Each integration process owns one fresh directory. Never sweep siblings:
// they may belong to parallel tests or be fixtures kept for diagnosis.
export async function createTestRun(prefix,{keep=process.env.ARACHNE_KEEP_TEST_DATA==='1'}={}){
  if(!/^[\p{L}\d][\p{L}\d -]*-$/u.test(prefix))throw Error('Invalid test directory prefix');
  await fs.mkdir(root,{recursive:true});
  if(await fs.realpath(root)!==root)throw Error('Refusing redirected test directory: '+root);
  const directory=await fs.mkdtemp(path.join(root,prefix));
  const owner=await fs.lstat(directory,{bigint:true});
  let cleanup;
  async function remove(){
    if(keep){
      console.log('Retained test data:',directory);
      return;
    }
    const current=await fs.lstat(directory,{bigint:true}).catch(error=>{
      if(error.code!=='ENOENT')throw error;
    });
    if(!current)return;
    if(!current.isDirectory()||current.dev!==owner.dev||current.ino!==owner.ino||
       await fs.realpath(directory)!==directory)throw Error('Test directory changed: '+directory);
    await fs.rm(directory,{recursive:true,force:true,maxRetries:6,retryDelay:200});
  }
  return {path:directory,[Symbol.asyncDispose](){return cleanup??=remove();}};
}
