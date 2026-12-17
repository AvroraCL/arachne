import fs from 'node:fs/promises';
import path from 'node:path';
import {packDirectory,unpack} from '../extension-package.mjs';

const [folder,output,keyFile]=process.argv.slice(2);
if(!folder||!output)throw Error('用法 node scripts/pack-extension.mjs 插件目录 输出.arcplugin [Ed25519私钥文件]');
const bytes=await packDirectory(folder,keyFile?await fs.readFile(keyFile):null);
const {manifest,digest,signer}=unpack(bytes);
await fs.writeFile(output,bytes,{flag:'wx'});
console.log(JSON.stringify({id:manifest.id,version:manifest.version,digest,signer}));
