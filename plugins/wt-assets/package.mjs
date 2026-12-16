// Keep the game reader out of desktop builds. Package only this release binary
// and notices for the locked dependency graph, never local models or paths.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {makePackage,unpack} from '../../workbench/console/extension-package.mjs';

const cwd=import.meta.dirname;
const manifest=JSON.parse(await fs.readFile(path.join(cwd,'manifest.json'),'utf8'));
const dist=path.join(cwd,'dist');
if(process.platform!=='win32'||process.arch!=='x64')throw Error('此打包脚本仅适用于 Windows x64');
const cargo=(...args)=>execFileSync('cargo',args,{cwd,encoding:'utf8',maxBuffer:16*1024**2,windowsHide:true});
cargo('build','--release','--locked');
const meta=JSON.parse(cargo('metadata','--locked','--format-version','1','--filter-platform','x86_64-pc-windows-msvc'));
if(meta.packages.find(p=>p.id===meta.resolve.root)?.version!==manifest.version)throw Error('插件版本与 Cargo.toml 不匹配');
const folder=path.join(meta.target_directory,'release');
const notices=[];
for(const pkg of meta.packages.filter(p=>p.id!==meta.resolve.root)){
  const dir=path.dirname(pkg.manifest_path);
  const licenses=(await fs.readdir(dir,{withFileTypes:true})).filter(f=>f.isFile()&&/^(license|notice|copyright)/i.test(f.name));
  if(!licenses.length)throw Error('缺少许可文件 '+pkg.name);
  notices.push(pkg.name+' '+pkg.version+' · '+pkg.license);
  for(const f of licenses)notices.push(await fs.readFile(path.join(dir,f.name),'utf8'));
}
await fs.mkdir(dist,{recursive:true});
await fs.writeFile(path.join(dist,'NOTICE.txt'),notices.join('\n\n'));
await fs.copyFile(path.join(folder,manifest.executable),path.join(dist,manifest.executable));
const bytes=await makePackage(manifest,dist,[manifest.executable,'NOTICE.txt']);
const file=path.join(dist,manifest.id+'-'+manifest.version+'-windows-x64.arcplugin');
await fs.writeFile(file,bytes);
console.log(file,unpack(bytes).digest);
