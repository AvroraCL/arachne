// Decode the same HDR/EXR variants as the editor. The path is local to the
// invoking CLI. Only the bounded RGBE payload goes to the project service.
import {open} from 'node:fs/promises';
import {basename} from 'node:path';
import {importPanorama} from './public/world-texture.mjs';

try{
  let raw='';
  process.stdin.setEncoding('utf8');
  for await(const chunk of process.stdin)raw+=chunk;
  const {source:file,width}=JSON.parse(raw);
  const handle=await open(file,'r');
  try{
    const info=await handle.stat();
    if(!info.isFile()||info.size>128*1024*1024)throw Error('请选择 128 MiB 以内的 HDR 或 EXR 全景图');
    const bytes=new Uint8Array(info.size);
    for(let pos=0;pos<bytes.length;){
      const {bytesRead}=await handle.read(bytes,pos,bytes.length-pos,pos);
      if(!bytesRead)throw Error('输入全景图不完整');
      pos+=bytesRead;
    }
    const result=await importPanorama({name:basename(file),size:bytes.byteLength,arrayBuffer:()=>bytes.buffer},width);
    process.stdout.write(JSON.stringify({world:result}));
  }finally{await handle.close();}
}catch(e){console.error(e.message.slice(0,300));process.exitCode=1;}
