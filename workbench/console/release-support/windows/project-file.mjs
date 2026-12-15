import fs from 'node:fs';
import path from 'node:path';

export function projectFileArgument(argv){
  return argv.slice(1).find(arg=>path.isAbsolute(arg)&&/\.arcd$/i.test(arg));
}

export async function importProjectFile(filename,origin,signal){
  const stat=await fs.promises.stat(filename);
  if(!stat.isFile()||stat.size<22)throw Error('请选择有效的工程文件');
  // The receiving service checks the portable archive ceiling and live disk space.
  const archive=await fs.openAsBlob(filename,{type:'application/zip'});
  const response=await fetch(origin+'/api/projects/paint-import',{
    method:'POST',headers:{Origin:origin},body:archive,signal,redirect:'error'
  });
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'工程导入失败');
  if(!/^[\w-]{1,100}$/.test(result.id))throw Error('工程 ID 无效');
  return result.id;
}
