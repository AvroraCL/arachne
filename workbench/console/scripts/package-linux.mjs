// Linux desktop: ship the same Rust supervisor, local service and Electron UI as Windows.
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import {archive,installLinuxBrowser} from './linux-runtime.mjs';
import {oidnRelease} from './oidn-release.mjs';
import path from 'node:path';
import {stagePackages} from '../extension-package.mjs';
import {APP_VERSION,PACKAGE_VERSION} from '../public/app-version.mjs';
import {digest,ensure,readJson} from '../update-format.mjs';
import {workspaceRoot} from '../workspace-paths.mjs';
import {stageReleaseDemo} from './release-demo.mjs';
import {windowsMenuIcons} from './windows-menu-icons.mjs';

ensure(process.platform==='linux'&&process.arch==='x64','需要 Linux x86_64 构建环境');
process.umask(0o022);
const root=path.resolve(import.meta.dirname,'..');
const output=path.resolve(process.env.ARACHNE_PACKAGE_OUTPUT_DIR||path.join(root,'release'));
const run=(program,args,opts={})=>execFileSync(program,args,{cwd:root,stdio:'inherit',...opts});
const copy=async(src,dst)=>fs.cp(src,dst,{recursive:true});
const write=async(file,text)=>{
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,text);
};
const electron='45.3.0';
const pkg=await readJson(path.join(root,'package.json'));
ensure(pkg.version===PACKAGE_VERSION,'工作台版本不一致');

const portable=process.argv.includes('--portable');
await fs.mkdir(output,{recursive:true});
const folderName='Arachne-'+APP_VERSION+'-linux-x64';
const filename=portable?folderName+'.tar.gz':'arachne_'+PACKAGE_VERSION+'_amd64.deb';
const destination=path.join(output,filename);
const zip='electron-v'+electron+'-linux-x64.zip';
const host=await archive(zip,'https://github.com/electron/electron/releases/download/v'+electron+'/'+zip,
  '4930ece46f988e5874df77e943d98a10655d3da9e268e66ed86c1250bdca089c');
const staging=await fs.mkdtemp(path.join(output,'.linux-'));
const deb=path.join(staging,'package'),bundle=portable?path.join(staging,folderName):path.join(deb,'opt/arachne');
const resources=path.join(bundle,'resources'),app=path.join(resources,'app');
const workspace=path.join(resources,'workspace'),target=path.join(workspace,'workbench/console');
const gui=path.join(bundle,'arachne-desktop'),cli=path.join(target,'arachne');
const node=path.join(resources,'runtime/node/bin/node');
const tool=path.join(target,'arachne-paint-tools');
try{
  await fs.mkdir(bundle,{recursive:true});
  run('unzip',['-q',host,'-d',bundle]);
  await fs.rename(path.join(bundle,'electron'),gui);
  await fs.unlink(path.join(resources,'default_app.asar'));
  const {executable:shell,version:chrome}=await installLinuxBrowser(path.join(resources,'runtime/browser'));
  await copy(await fs.realpath(process.execPath),node);
  await copy(path.join(root,'release-support/licenses'),path.join(resources,'licenses'));
  for(const name of ['workspace-paths.json','LICENSE','THIRD_PARTY.md'])
    await copy(path.join(workspaceRoot,name),path.join(workspace,name));
  for(const name of await fs.readdir(root)){
    if(name.endsWith('.mjs')||['package.json','package-lock.json','public'].includes(name))
      await copy(path.join(root,name),path.join(target,name));
  }
  for(const [name,version] of Object.entries(pkg.dependencies)){
    const src=path.join(root,'node_modules',name);
    ensure((await readJson(path.join(src,'package.json'))).version===version,'依赖版本不一致：'+name);
    await copy(src,path.join(target,'node_modules',name));
  }
  // Stage OIDN runtime libraries without symlinks or duplicate copies:
  // keep libOpenImageDenoise.so (loaded by Rust) and each SONAME target once,
  // skipping cmake files and unversioned dev symlinks.
  const stageOidn=async(srcDir,dstDir)=>{
    await fs.cp(path.join(srcDir,'doc'),path.join(dstDir,'doc'),{recursive:true});
    const libSrc=path.join(srcDir,'lib'),libDst=path.join(dstDir,'lib');
    await fs.mkdir(libDst,{recursive:true});
    const entries=await fs.readdir(libSrc,{withFileTypes:true});
    const sonameTargets=new Set();
    for(const entry of entries){
      if(!entry.isSymbolicLink())continue;
      if(entry.name.endsWith('.so')&&entry.name!=='libOpenImageDenoise.so')continue;
      const resolved=await fs.realpath(path.join(libSrc,entry.name));
      if(entry.name!=='libOpenImageDenoise.so')sonameTargets.add(path.basename(resolved));
      await fs.copyFile(resolved,path.join(libDst,entry.name));
    }
    for(const entry of entries){
      if(!entry.isFile()||sonameTargets.has(entry.name))continue;
      await fs.copyFile(path.join(libSrc,entry.name),path.join(libDst,entry.name));
    }
    ensure((await fs.readdir(libDst)).some(name=>name.startsWith('libOpenImageDenoise_core.so.')),'OIDN 核心库缺失');
  };
  const localOidn=path.join(root,'oidn');
  if(await fs.stat(path.join(localOidn,'lib/libOpenImageDenoise.so')).catch(()=>null)){
    await stageOidn(localOidn,path.join(target,'oidn'));
  }else{
    const [oidnName,oidnUrl,oidnHash]=oidnRelease('linux-x64');
    const oidnArchive=await archive(oidnName,oidnUrl+oidnName,oidnHash);
    const oidnStage=path.join(staging,'oidn');
    await fs.mkdir(oidnStage,{recursive:true});
    run('tar',['-xf',oidnArchive,'-C',oidnStage,'--strip-components','1']);
    await stageOidn(oidnStage,path.join(target,'oidn'));
  }
  await stagePackages(root,target);
  run('cargo',['run','--locked','--quiet','--manifest-path','native-paint/build-tools/Cargo.toml','--','native',target]);
  run(tool,['check-runtime',path.join(target,'libarachne_paint.so'),shell,node]);
  const inputs=await stageReleaseDemo(workspace,tool);
  const sourceCommit=run('git',['rev-parse','HEAD'],{stdio:'pipe',encoding:'utf8'}).trim();
  const sourceDirty=run('git',['status','--porcelain'],{stdio:'pipe',encoding:'utf8'}).trim().length>0;
  const info={version:APP_VERSION,packageVersion:PACKAGE_VERSION,buildId:randomUUID(),sourceCommit,sourceDirty,
    platform:'linux-x64',electron,node:process.version,browser:chrome,created:new Date().toISOString(),inputs,
    updateKey:process.env.ARACHNE_UPDATE_PUBLIC_KEY||null};
  await write(path.join(resources,'build-info.json'),JSON.stringify(info));

  const shared=path.join(root,'release-support/windows'),linux=path.join(root,'release-support/linux');
  for(const name of ['main.mjs','preload.cjs','project-file.mjs','window-state.mjs','download-target.mjs','close-check.mjs','native-service.mjs'])
    await copy(path.join(shared,name),path.join(app,name));
  const metadata=await readJson(path.join(shared,'app.json'));
  ensure(metadata.version===PACKAGE_VERSION,'桌面应用版本不一致');
  await write(path.join(app,'package.json'),JSON.stringify(metadata));
  await write(path.join(app,'menu-icons.json'),JSON.stringify(await windowsMenuIcons()));
  const icon=path.join(shared,'arachne-desktop.png');
  await copy(icon,path.join(app,'arachne.png'));
  const buildPortable=async()=>{
    const electronBin=path.join(bundle,'arachne-desktop.bin');
    await fs.rename(gui,electronBin);
    await write(gui,[
      '#!/bin/sh',
      'set -eu',
      'SELF=$(readlink -f "$0")',
      'DIR=$(dirname "$SELF")',
      'SANDBOX="$DIR/chrome-sandbox"',
      'RESTRICTED=0',
      'if [ -r /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]; then',
      '  [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns)" = "1" ] && RESTRICTED=1',
      'fi',
      'if [ -r /proc/sys/kernel/unprivileged_userns_clone ]; then',
      '  [ "$(cat /proc/sys/kernel/unprivileged_userns_clone)" = "0" ] && RESTRICTED=1',
      'fi',
      'if [ "$RESTRICTED" = "1" ] && { [ ! -u "$SANDBOX" ] || [ "$(stat -c %u "$SANDBOX" 2>/dev/null || echo 1)" != "0" ]; }; then',
      '  echo "arachne-desktop: unprivileged user namespaces are restricted and chrome-sandbox is not root-owned setuid; launching with --no-sandbox. For full sandboxing, install the .deb package or run: sudo chown root:root \\"$SANDBOX\\" && sudo chmod 4755 \\"$SANDBOX\\"" >&2',
      '  exec "$DIR/arachne-desktop.bin" --no-sandbox "$@"',
      'fi',
      'exec "$DIR/arachne-desktop.bin" "$@"',
      ''
    ].join('\n'));
    await fs.chmod(gui,0o755);
    await fs.symlink(path.relative(bundle,cli),path.join(bundle,'arachne'));
    run('chmod',['-R','go-w',bundle]);
    const mtime='@'+(process.env.SOURCE_DATE_EPOCH||run('git',['log','-1','--format=%ct'],{stdio:'pipe',encoding:'utf8'}).trim());
    run('tar',['--owner=0','--group=0','--numeric-owner','--sort=name','--mtime='+mtime,
      '-czf',path.join(staging,filename),'-C',staging,folderName]);
  };
  const buildDeb=async()=>{
    const share=path.join(deb,'usr/share'),bin=path.join(deb,'usr/bin');
    await fs.mkdir(bin,{recursive:true});
    for(const file of [gui,cli])await fs.symlink(path.relative(bin,file),path.join(bin,path.basename(file)));
    await copy(icon,path.join(share,'icons/hicolor/512x512/apps/com.arachne.Workbench.png'));
    const desktop=path.join(share,'applications/com.arachne.Workbench.desktop');
    await copy(path.join(linux,'com.arachne.Workbench.desktop'),desktop);
    run('desktop-file-validate',[desktop]);
    await copy(path.join(linux,'com.arachne.Workbench.xml'),path.join(share,'mime/packages/com.arachne.Workbench.xml'));

    // Use the actual ELF requirements, including the build host's glibc version.
    await fs.mkdir(path.join(deb,'DEBIAN'));
    await write(path.join(staging,'debian/control'),'Source: arachne\n\nPackage: arachne\nArchitecture: amd64\n');
    const required=run('dpkg-shlibdeps',['-O','--ignore-missing-info','-l'+bundle,'-l'+path.join(target,'oidn/lib'),
      gui,node,shell,cli,tool,path.join(target,'libarachne_paint.so'),path.join(target,'oidn/lib/libOpenImageDenoise.so')],
      {cwd:staging,stdio:['ignore','pipe','inherit'],encoding:'utf8'}).trim().replace(/^shlibs:Depends=/,'');
    ensure(required.includes('libc6'),'无法确定运行时依赖');
    const size=run('du',['-sk',deb],{stdio:'pipe',encoding:'utf8'}).split('\t')[0];
    await write(path.join(deb,'DEBIAN/control'),[
      'Package: arachne','Version: '+PACKAGE_VERSION,'Architecture: amd64','Section: graphics','Priority: optional',
      'Maintainer: Arachne contributors <noreply@users.noreply.github.com>',
      'Installed-Size: '+size,
      'Depends: '+required+', desktop-file-utils, shared-mime-info, xdg-utils, libvulkan1',
      'Description: Arachne 3D painting workbench and command-line tools',''
    ].join('\n'));
    run('chmod',['-R','go-w',deb]);
    // dpkg-deb sets root ownership inside the archive, never on the build machine.
    await fs.chmod(path.join(bundle,'chrome-sandbox'),0o4755);
    run('dpkg-deb',['--root-owner-group','-Zzstd','-z8','--build',deb,path.join(staging,filename)]);
  };
  await (portable?buildPortable():buildDeb());
  await fs.rename(path.join(staging,filename),destination);
  await write(destination+'.sha256',await digest(destination)+'  '+filename+'\n');
  if(process.env.ARACHNE_STAGE_CANDIDATE==='1'){
    const candidateDir=path.join(output,folderName);
    await fs.rename(bundle,candidateDir);
  }
  console.log(destination);
}finally{
  await fs.rm(staging,{recursive:true,force:true});
}
