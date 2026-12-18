// Reuse the editor's EXR/HDR limits, linear RGBE conversion and sun direction.
import fs from 'node:fs/promises';
import path from 'node:path';
import {importPanorama} from './public/world-texture.mjs';
try{
  let raw='';
  process.stdin.setEncoding('utf8');
  for await(const chunk of process.stdin)raw+=chunk;
  const {source}=JSON.parse(raw);
  const meta=await fs.stat(source);
  if(!meta.isFile()||meta.size>128*1024*1024)throw Error('请选择 128 MiB 以内的 HDR 或 EXR');
  const file=new File([await fs.readFile(source)],path.basename(source));
  process.stdout.write(JSON.stringify({world:await importPanorama(file)}));
}catch(e){console.error(e.message);process.exitCode=1;}
