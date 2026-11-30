import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {registry} from 'playwright-core/lib/server/registry/index';
import {stageReleaseDemo} from './release-demo.mjs';
import {buildPaintKernel,paintKernelName} from './build-paint-kernel.mjs';
import {paintToolsName} from '../paint-tools.mjs';
import {APP_VERSION,PACKAGE_VERSION} from '../public/app-version.mjs';
import {workspaceRoot} from '../workspace-paths.mjs';

const root=path.resolve(import.meta.dirname,'..');
const output=path.resolve(process.env.ARACHNE_PACKAGE_OUTPUT_DIR||path.join(root,'release'));
const cache=path.resolve(process.env.ARACHNE_WIN_RUNTIME_CACHE||path.join(os.tmpdir(),'arachne-windows-runtime'));
const includeBlender=process.env.ARACHNE_PACKAGE_INCLUDE_BLENDER==='1';
const baseName='Arachne-'+APP_VERSION+'-windows-x64'+(includeBlender?'-with-blender':'');
const electron='45.3.0',blender='5.2.3';
const archives=[
  ['electron-v'+electron+'-win32-x64.zip','https://github.com/electron/electron/releases/download/v'+electron+'/',
    'b43b532e712a4323f4224627b73808a039c9769fdf7ba1dbc3cb49c1dbfa350b'],
  ...(includeBlender?[['blender-'+blender+'-windows-x64.zip','https://download.blender.org/release/Blender5.2/',
    '723f08a4401502561eb763cdeacf8745b31e5f3f154d287d3830d97cf75dc2fb']]:[])
];
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const write=async(file,value)=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(value,null,2)+'\n');};
const copy=async(from,to)=>{await fs.mkdir(path.dirname(to),{recursive:true});await fs.copyFile(from,to);};
const tree=(from,to)=>fs.cp(from,to,{recursive:true,filter:file=>!['.DS_Store','__pycache__'].includes(path.basename(file))&&!file.endsWith('.pyc')});
const exists=file=>fs.access(file).then(()=>true,()=>false);
const run=(file,args,options={})=>execFileSync(file,args,{cwd:root,windowsHide:true,stdio:'inherit',...options});
async function hash(file){
  const digest=createHash('sha256');
  for await(const bytes of createReadStream(file))digest.update(bytes);
  return digest.digest('hex');
}

async function download([name,url,expected]){
  const file=path.join(cache,name);
  if(await exists(file)){
    if(await hash(file)===expected)return file;
    throw Error('Cached archive checksum mismatch: '+file);
  }
  const pending=file+'.'+randomUUID()+'.tmp';
  try{
    run(process.platform==='win32'?'curl.exe':'curl',
      ['--fail','--location','--retry','2','--max-time','900','--output',pending,url+name]);
    if(await hash(pending)!==expected)throw Error('Archive checksum mismatch: '+name);
    await fs.rename(pending,file);
    return file;
  }finally{await fs.rm(pending,{force:true});}
}

async function stageWorkbench(workspace){
  const target=path.join(workspace,'workbench/console'),pkg=await read(path.join(root,'package.json'));
  if(pkg.version!==PACKAGE_VERSION)throw Error('Version metadata disagrees');
  for(const entry of await fs.readdir(root))
    if(/\.(mjs|py)$/.test(entry)||['package.json','package-lock.json'].includes(entry))
      await copy(path.join(root,entry),path.join(target,entry));
  await tree(path.join(root,'public'),path.join(target,'public'));
  for(const name of ['release-runtime.mjs','release-mcp.mjs'])
    await copy(path.join(import.meta.dirname,name),path.join(target,'scripts',name));
  for(const [name,version] of Object.entries(pkg.dependencies)){
    const dependency=path.join(root,'node_modules',name);
    if((await read(path.join(dependency,'package.json'))).version!==version)throw Error('Unexpected dependency version: '+name);
    await tree(dependency,path.join(target,'node_modules',name));
  }
  const tools=path.join(root,'../tools');
  for(const name of await fs.readdir(tools))
    if(name.endsWith('.py'))await copy(path.join(tools,name),path.join(workspace,'workbench/tools',name));
  for(const name of ['workspace-paths.json','LICENSE','THIRD_PARTY.md'])
    await copy(path.join(workspaceRoot,name),path.join(workspace,name));
}

await fs.mkdir(output,{recursive:true});
await fs.mkdir(cache,{recursive:true});
const destination=path.join(output,baseName),zip=destination+'.zip';
if(await exists(destination)||await exists(zip))throw Error('Windows release already exists: '+destination);
const staging=await fs.mkdtemp(path.join(output,'.windows-'));
try{
  const [electronZip,blenderZip]=await Promise.all(archives.map(download));
  const host=path.join(staging,'host-tools');
  const hostKernel=await buildPaintKernel(host),hostTool=path.join(host,paintToolsName());
  const bundle=path.join(staging,baseName),resources=path.join(bundle,'resources');
  const blenderRoot=path.join(resources,'runtime/blender');
  const extract=(file,target)=>run(hostTool,['unpack-release',file,target]);
  extract(electronZip,bundle);
  await fs.rename(path.join(bundle,'electron.exe'),path.join(bundle,'Arachne.exe'));
  await fs.rm(path.join(resources,'default_app.asar'),{force:true});
  if(blenderZip){
    extract(blenderZip,staging);
    await fs.rename(path.join(staging,path.basename(blenderZip,'.zip')),blenderRoot);
  }

  const renderBrowser=process.env.ARACHNE_PACKAGE_WIN_BROWSER||
    path.dirname(registry.findExecutable('chromium-headless-shell').executablePath());
  if(!await exists(path.join(renderBrowser,'chrome-headless-shell.exe')))
    throw Error('请先安装 Windows Chromium Headless Shell，跨平台构建可设置 ARACHNE_PACKAGE_WIN_BROWSER');
  await tree(renderBrowser,path.join(resources,'runtime/browser'));
  const workspace=path.join(resources,'workspace');
  await stageWorkbench(workspace);
  const consoleOut=path.join(workspace,'workbench/console');
  const nativeWindows=process.platform==='win32'&&process.arch==='x64';
  if(nativeWindows){
    await copy(hostKernel,path.join(consoleOut,paintKernelName()));
    await copy(hostTool,path.join(consoleOut,paintToolsName()));
  }else{
    const kernel=process.env.ARACHNE_WINDOWS_PAINT_KERNEL;
    if(!kernel)throw Error('跨平台打包需要设置 ARACHNE_WINDOWS_PAINT_KERNEL，指向已构建的 Windows x64 原生库');
    await copy(kernel,path.join(consoleOut,paintKernelName('win32')));
    const tools=paintToolsName('win32'),tool=path.join(path.dirname(kernel),tools);
    if(!await exists(tool))throw Error('Windows x64 原生库旁缺少 '+tools+'，请重新构建原生组件');
    await copy(tool,path.join(consoleOut,tools));
  }
  const inputs=await stageReleaseDemo(workspace,hostTool);
  for(const name of ['Rust-LICENSE-APACHE.txt','Rust-LICENSE-MIT.txt','Rust-PNG-LICENSES.txt','Rust-ICC-LICENSES.txt','Rust-TIFF-LICENSES.txt','Rust-FONT-LICENSES.txt','Rust-SELECTION-LICENSES.txt'])
    await copy(path.join(root,'release-support/licenses',name),path.join(resources,'licenses',name));
  const native=path.join(root,'release-support/windows'),app=path.join(resources,'app');
  await copy(path.join(native,'app.json'),path.join(app,'package.json'));
  for(const name of ['main.mjs','preload.cjs','window-state.mjs','download-target.mjs','close-check.mjs'])await copy(path.join(native,name),path.join(app,name));
  run(hostTool,['release-ico',
    path.join(root,'public/arachne-icon.png'),path.join(app,'arachne.ico')]);
  const mcp=await fs.readFile(path.join(native,'ArachneMCP.cmd'),'utf8');
  await fs.writeFile(path.join(bundle,'ArachneMCP.cmd'),mcp.replace(/\r?\n/g,'\r\n'));
  await copy(path.join(native,'Windows.md'),path.join(bundle,'使用说明.md'));
  const sourceCommit=run('git',['rev-parse','HEAD'],{stdio:'pipe',encoding:'utf8'}).trim();
  const info={version:APP_VERSION,packageVersion:PACKAGE_VERSION,buildId:randomUUID(),sourceCommit,platform:'windows-x64',
    electron,blender:includeBlender?blender:null,inputs,created:new Date().toISOString()};
  await write(path.join(resources,'build-info.json'),info);

  console.log('Compressing Windows desktop package');
  const packed=path.join(staging,baseName+'.zip');
  run(hostTool,['pack-release',bundle,packed]);
  const digest=await hash(packed);
  await fs.rename(bundle,destination);
  await fs.rename(packed,zip);
  await fs.writeFile(zip+'.sha256',digest+'  '+path.basename(zip)+'\n');
  console.log(zip);
}finally{await fs.rm(staging,{recursive:true,force:true});}
