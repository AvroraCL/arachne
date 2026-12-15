// Build a seekable full package. The same signed index is also a universal
// delta map against any prior workspace, with no per-version patch matrix.
import {sign,createPublicKey} from 'node:crypto';
import fs from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {releaseExtensions} from '../extension-package.mjs';
import {walk,readJson,ensure,asset,sha,decode} from '../update-format.mjs';

export async function buildUpdate(resources,output,channel,key,notes){
  const info=await readJson(path.join(resources,'build-info.json'));
  ensure(info.updateKey&&createPublicKey(key).export({format:'pem',type:'spki'}).trim()===info.updateKey.trim(),'签名密钥与桌面公钥不匹配');
  const root=path.join(resources,'workspace'),files=[];
  const name=asset(channel,info.platform);
  await fs.mkdir(output,{recursive:true});
  await releaseExtensions(path.join(root,'workbench/console/extensions'),output,key,name);
  const temp=await fs.mkdtemp(path.join(output,'.index-'));
  try{
    const data=path.join(temp,'members');
    for(const file of (await walk(root)).sort()){
      const src=path.join(root,file),bytes=await fs.readFile(src),packed=gzipSync(bytes);
      const exec=!!((await fs.stat(src)).mode&0o111);
      files.push([file,bytes.length,sha(bytes),packed.length,exec]);
      await fs.appendFile(data,packed);
    }
    const payload=JSON.stringify({protocol:1,host:1,storage:1,read:[1,2],channel,version:info.version,
      platform:info.platform,buildId:info.buildId,notes,files});
    const index=Buffer.from(JSON.stringify({payload,signature:sign(null,Buffer.from(payload),key).toString('base64')}));
    const manifest=decode(index,{...info,buildId:null},channel);
    const length=Buffer.alloc(4);length.writeUInt32BE(index.length);
    const archive=path.join(output,name+'.arcupdate');
    await fs.writeFile(archive,Buffer.concat([length,index]),{flag:'wx'});
    const handle=await fs.open(data);
    try{await fs.appendFile(archive,handle.createReadStream());}finally{await handle.close();}
    ensure((await fs.stat(archive)).size===manifest.length);
    await fs.writeFile(path.join(output,name+'.json'),index,{flag:'wx'});
    return {archive,index,manifest};
  }finally{await fs.rm(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [resources,out,channel,notes]=process.argv.slice(2);
  console.log((await buildUpdate(resources,out,channel,process.env.ARACHNE_UPDATE_PRIVATE_KEY,notes??'')).archive);
}
