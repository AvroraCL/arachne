import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import fs from 'node:fs/promises';
import {bundleWorkbench} from './bundle-workbench.mjs';
import {stagePackages} from '../extension-package.mjs';
import os from 'node:os';
import path from 'node:path';
import {oidnRelease} from './oidn-release.mjs';
import {windowsBrowser,checkWindowsBinary} from './windows-runtime.mjs';
import {publishDirectory} from './plugin-runtime.mjs';
import {pathToFileURL} from 'node:url';
import {registry} from 'playwright-core/lib/server/registry/index';
import {stageReleaseDemo} from './release-demo.mjs';
import {paintKernelName,paintToolsName} from '../paint-tools.mjs';
import metadata from '../release-support/windows/app.json' with {type:'json'};
import {windowsSigning} from './windows-signing.mjs';
import {windowsMenuIcons} from './windows-menu-icons.mjs';
import {APP_VERSION,PACKAGE_VERSION} from '../public/app-version.mjs';
import {workspaceRoot} from '../workspace-paths.mjs';
import {Data,NtExecutable,NtExecutableResource,Resource} from 'resedit';

const root=path.resolve(import.meta.dirname,'..');
const output=path.resolve(process.env.ARACHNE_PACKAGE_OUTPUT_DIR||path.join(root,'release'));
const cache=path.resolve(process.env.ARACHNE_WIN_RUNTIME_CACHE||path.join(os.tmpdir(),'arachne-windows-runtime'));
const baseName=metadata.productName+'-'+APP_VERSION+'-windows-x64';
const electron='45.3.0';
const electronArchive=['electron-v'+electron+'-win32-x64.zip','https://github.com/electron/electron/releases/download/v'+electron+'/',
  'b43b532e712a4323f4224627b73808a039c9769fdf7ba1dbc3cb49c1dbfa350b'];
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

async function download([name,url,expected,remote=name]){
  const file=path.join(cache,name);
  if(await exists(file)){
    if(await hash(file)===expected)return file;
    throw Error('Cached archive checksum mismatch: '+file);
  }
  const pending=file+'.'+randomUUID()+'.tmp';
  try{
    run(process.platform==='win32'?'curl.exe':'curl',
      ['--fail','--location','--retry','2','--max-time','900','--output',pending,url+remote]);
    if(await hash(pending)!==expected)throw Error('Archive checksum mismatch: '+name);
    await fs.rename(pending,file);
    return file;
  }finally{await fs.rm(pending,{force:true});}
}

async function stageWorkbench(workspace,oidn){
  const target=path.join(workspace,'workbench/console'),pkg=await read(path.join(root,'package.json'));
  if(pkg.version!==PACKAGE_VERSION)throw Error('Version metadata disagrees');
  for(const entry of await fs.readdir(root))
    if(entry.endsWith('.mjs')||['package.json','package-lock.json'].includes(entry))
      await copy(path.join(root,entry),path.join(target,entry));
  await tree(path.join(root,'public'),path.join(target,'public'));
  await bundleWorkbench(root,target);
  await stagePackages(root,target,{lean:process.env.ARACHNE_LEAN==='1',platform:'windows-x64'});
  if(await fs.stat(path.join(oidn,'bin/OpenImageDenoise.dll')).catch(()=>null)){
    for(const name of ['bin','doc'])await tree(path.join(oidn,name),path.join(target,'oidn',name));
  }
  for(const [name,version] of Object.entries(pkg.dependencies)){
    const dependency=path.join(root,'node_modules',name);
    if((await read(path.join(dependency,'package.json'))).version!==version)throw Error('Unexpected dependency version: '+name);
    await tree(dependency,path.join(target,'node_modules',name));
  }
  for(const name of ['workspace-paths.json','LICENSE','THIRD_PARTY.md'])
    await copy(path.join(workspaceRoot,name),path.join(workspace,name));
}

await fs.mkdir(output,{recursive:true});
await fs.mkdir(cache,{recursive:true});
const destination=path.join(output,baseName),zip=destination+'.zip';
if(await exists(destination)||await exists(zip))throw Error('Windows release already exists: '+destination);
const staging=await fs.mkdtemp(path.join(output,'.windows-'));
try{
  const electronZip=await download(electronArchive);
  const host=path.join(staging,'host-tools');
  const build=(action,dir)=>run('cargo',['run','--locked','--quiet','--manifest-path','native-paint/build-tools/Cargo.toml','--',action,dir]);
  build('native',host);
  const hostKernel=path.join(host,paintKernelName()),hostTool=path.join(host,paintToolsName());
  const bundle=path.join(staging,baseName),resources=path.join(bundle,'resources');
  const extract=(file,target)=>run(hostTool,['unpack-release',file,target]);
  extract(electronZip,bundle);
  await fs.rm(path.join(resources,'default_app.asar'),{force:true});

  const nativeWindows=process.platform==='win32'&&process.arch==='x64';
  let renderBrowser=process.env.ARACHNE_PACKAGE_WIN_BROWSER;
  if(!renderBrowser&&nativeWindows)
    renderBrowser=path.dirname(registry.findExecutable('chromium-headless-shell').executablePath());
  if(!renderBrowser){
    const browser=windowsBrowser(await read(path.join(root,'node_modules/playwright-core/browsers.json')));
    const dest=path.join(staging,'browser');
    extract(await download(browser),dest);
    renderBrowser=path.join(dest,'chrome-headless-shell-win64');
  }
  await checkWindowsBinary(path.join(renderBrowser,'chrome-headless-shell.exe'));
  await tree(renderBrowser,path.join(resources,'runtime/browser'));

  let oidn=path.join(root,'oidn');
  if(!nativeWindows){
    const dest=path.join(staging,'oidn');
    const release=oidnRelease('win32-x64');
    extract(await download(release),dest);
    oidn=path.join(dest,release[0].slice(0,-4));
    await checkWindowsBinary(path.join(oidn,'bin/OpenImageDenoise.dll'));
  }
  const workspace=path.join(resources,'workspace');
  await stageWorkbench(workspace,oidn);
  const consoleOut=path.join(workspace,'workbench/console');
  // Optional, build-time composition only. This entry cannot come from an installed plugin.
  const profile=process.env.ARACHNE_PACKAGE_PROFILE;
  if(profile){
    if(!path.isAbsolute(profile))throw Error('打包配置需要绝对路径');
    const {stageProfile}=await import(pathToFileURL(profile));
    await stageProfile({bundle,resources,workspace,checkWindowsBinary});
  }
  let kernel=hostKernel;
  if(!nativeWindows){
    kernel=process.env.ARACHNE_WINDOWS_PAINT_KERNEL;
    if(!kernel){
      const dest=path.join(staging,'win64');
      build('windows-x64',dest);
      kernel=path.join(dest,paintKernelName('win32'));
    }
  }
  const tools=paintToolsName('win32'),cli=path.join(path.dirname(kernel),'arachne.exe');
  const windowsTool=path.join(path.dirname(kernel),tools);
  for(const file of [kernel,windowsTool,cli])await checkWindowsBinary(file);
  await copy(kernel,path.join(consoleOut,paintKernelName('win32')));
  await copy(windowsTool,path.join(consoleOut,tools));
  await copy(cli,path.join(bundle,'bin','arachne.exe'));
  await copy(path.join(root,'release-support/windows/Install-CLI.ps1'),path.join(bundle,'Install-CLI.ps1'));
  const inputs=await stageReleaseDemo(workspace,hostTool);
  for(const name of ['Rust-LICENSE-APACHE.txt','Rust-LICENSE-MIT.txt','Rust-PNG-LICENSES.txt','Rust-ICC-LICENSES.txt','Rust-LAYERED-LICENSES.txt','Rust-TIFF-LICENSES.txt','Rust-FONT-LICENSES.txt','Rust-SELECTION-LICENSES.txt','Rust-MCP-LICENSES.txt','Rust-UPLOAD-LICENSES.txt','Rust-CLI-LICENSES.txt','Rust-MMD-LICENSES.txt'])
    await copy(path.join(root,'release-support/licenses',name),path.join(resources,'licenses',name));
  const native=path.join(root,'release-support/windows'),app=path.join(resources,'app');
  await copy(path.join(native,'app.json'),path.join(app,'package.json'));
  await write(path.join(app,'menu-icons.json'),await windowsMenuIcons());
  for(const name of ['main.mjs','preload.cjs','project-file.mjs','arcd-document.ico','window-state.mjs','download-target.mjs','close-check.mjs','native-service.mjs'])await copy(path.join(native,name),path.join(app,name));
  run(hostTool,['release-ico',
    path.join(native,'arachne-desktop.png'),path.join(app,'arachne.ico'),'--desktop']);
  const runtime=path.join(bundle,'electron.exe');
  const executable=NtExecutable.from(await fs.readFile(runtime),{ignoreCert:true});
  const resourcesPE=NtExecutableResource.from(executable);
  const icons=Data.IconFile.from(await fs.readFile(path.join(app,'arachne.ico'))).icons.map(item=>item.data);
  const groups=Resource.IconGroupEntry.fromEntries(resourcesPE.entries);
  const versions=Resource.VersionInfo.fromEntries(resourcesPE.entries);
  if(!groups.length||!versions.length)throw Error('Electron runtime lacks Windows icon or version resources');
  for(const {id,lang} of groups)Resource.IconGroupEntry.replaceIconsForResource(resourcesPE.entries,id,lang,icons);
  for(const version of versions){
    for(const language of version.getAllLanguagesForStringValues()){
      version.setFileVersion(PACKAGE_VERSION.split('-')[0],language.lang);
      version.setProductVersion(PACKAGE_VERSION.split('-')[0],language.lang);
      version.setStringValues(language,{ProductName:metadata.productName,FileDescription:metadata.productName,
        InternalName:'Arachne',OriginalFilename:'Arachne.exe',CompanyName:'Arachne contributors',
        ProductVersion:APP_VERSION,FileVersion:PACKAGE_VERSION});
    }
    version.outputToResourceEntries(resourcesPE.entries);
  }
  resourcesPE.outputResource(executable);
  await fs.writeFile(path.join(bundle,'Arachne.exe'),Buffer.from(executable.generate()));
  await checkWindowsBinary(path.join(bundle,'Arachne.exe'));
  await fs.unlink(runtime);
  await copy(path.join(native,'Windows.md'),path.join(bundle,'使用说明.md'));
  const sourceCommit=run('git',['rev-parse','HEAD'],{stdio:'pipe',encoding:'utf8'}).trim();
  const sourceDirty=Boolean(run('git',['status','--porcelain'],{stdio:'pipe',encoding:'utf8'}).trim());
  const info={updateKey:process.env.ARACHNE_UPDATE_PUBLIC_KEY||null,version:APP_VERSION,packageVersion:PACKAGE_VERSION,buildId:randomUUID(),sourceCommit,sourceDirty,platform:'windows-x64',
    electron,inputs,created:new Date().toISOString()};
  await write(path.join(resources,'build-info.json'),info);

  const signer=windowsSigning();
  if(signer)for(const file of ['Arachne.exe','bin/arachne.exe','resources/workspace/workbench/console/arachne-paint-tools.exe',
    'resources/workspace/workbench/console/arachne_paint.dll'])signer.sign(path.join(bundle,file));
  await copy(path.join(bundle,'bin','arachne.exe'),path.join(consoleOut,'arachne.exe'));
  if(await exists(path.join(resources,'runtime/blender')))throw Error('Blender 仅在安装原生插件时按需获取');
  console.log('Compressing Windows desktop package');
  const packed=path.join(staging,baseName+'.zip');
  run(hostTool,['pack-release',bundle,packed]);
  const digest=await hash(packed);
  await publishDirectory(bundle,destination);
  await fs.rename(packed,zip);
  await fs.writeFile(zip+'.sha256',digest+'  '+path.basename(zip)+'\n');
  console.log(zip);
}finally{await fs.rm(staging,{recursive:true,force:true});}
