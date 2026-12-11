// Install the optional native filter locally. Never download code at render time.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const releases={
  'darwin-arm64':['arm64.macos.tar.gz','98e0aca8e7ab69e9f4f0191582a500fd8b0d9085d68662f18ab6469e934a6efd'],
  'darwin-x64':['x86_64.macos.tar.gz','a4341639005a33ce0d944bd7c771ce34de1465be7eb3189b7c3b5b0064429832'],
  'linux-x64':['x86_64.linux.tar.gz','743c3e2aff8c220d5d70fe6cb970fb3d36f2702d2693c61d1d148e404cf37cd6'],
  'win32-x64':['x64.windows.zip','f11f91bc072a5e3a564515724cb72ab8fcfbc445c84a84c197ff9b16cc01396f']
};
const release=releases[process.platform+'-'+process.arch];
if(!release)throw Error('当前平台没有可用的 OIDN 安装包');
const [suffix,digest]=release,filename='oidn-2.5.1.'+suffix;
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-oidn-'));
const target=path.resolve(import.meta.dirname,'../oidn');
try{
  const archive=path.join(temp,filename);
  if(process.argv[2])await fs.copyFile(process.argv[2],archive);
  else execFileSync('curl',['-fL','--retry','3','-o',archive,
    'https://github.com/RenderKit/oidn/releases/download/v2.5.1/'+filename],{stdio:'inherit'});
  if(createHash('sha256').update(await fs.readFile(archive)).digest('hex')!==digest)
    throw Error('OIDN 安装包校验失败');
  execFileSync('tar',['-xf',archive,'-C',temp,'--strip-components','1']);
  for(const folder of ['doc',process.platform==='win32'?'bin':'lib']){
    await fs.cp(path.join(temp,folder),path.join(target,folder),{recursive:true,verbatimSymlinks:true});
  }
  console.log('OIDN 2.5.1 已安装到 '+target);
}finally{await fs.rm(temp,{recursive:true,force:true});}
