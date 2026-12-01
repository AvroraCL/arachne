import {callPathKernel,checkedRootAliases} from './release-paths.mjs';
import path from 'node:path';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';

export const workspaceRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const aliases=JSON.parse(fs.readFileSync(path.join(workspaceRoot,'workspace-paths.json'),'utf8'));
if(process.env.ARACHNE_PATH_ALIASES){
  const saved=JSON.parse(fs.readFileSync(process.env.ARACHNE_PATH_ALIASES,'utf8'));
  aliases.roots.push(...checkedRootAliases(saved.roots));
}
export const workspacePathLayout=()=>({
  windows:process.platform==='win32',workspace:workspaceRoot,cwd:process.cwd(),roots:aliases.roots,files:aliases.files||{}
});
const mapSource=(operation,source)=>callPathKernel(operation,[workspacePathLayout(),source],'登记路径无效或越出工作区');

export const resolveSource=source=>mapSource(0,source);
export const portableSource=source=>mapSource(1,source);
