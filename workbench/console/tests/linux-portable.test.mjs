import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';
import {createTestRun} from './test-run-directory.mjs';

test('portable launcher never adds sandbox overrides, even on restricted systems',
  {skip:process.platform==='win32'},async()=>{
    await using run=await createTestRun('portable launcher-');
    const script=await fs.readFile(new URL('../release-support/linux/portable-launcher.sh',import.meta.url),'utf8');
    const launcher=path.join(run.path,'arachne-desktop');
    // Isolate the two kernel switches without changing the host's policy.
    await fs.writeFile(launcher,script.replaceAll('/proc/sys/kernel/','./').replace(/for helper in .*; do/,'for helper in ./missing; do').replace(/for browser in .*; do/,'for browser in /bin/sh; do'),{mode:0o755});
    await fs.writeFile(launcher+'.bin','#!/bin/sh\n[ -z "${CHROME_DEVEL_SANDBOX+set}" ] || exit 10\nprintf "%s\\n" "$@"\nexit 42\n',{mode:0o755});
    const runtime=path.join(run.path,'resources/runtime/node/bin');
    await fs.mkdir(runtime,{recursive:true});
    await fs.copyFile(launcher+'.bin',path.join(runtime,'node'));
    const args=['model with spaces.arcd','--example','*'];
    for(const [apparmor,clone,fallback] of [[null,null,false],[0,1,false],[1,1,true],[0,0,true],[1,0,true]]){
      if(apparmor!==null){
        await fs.writeFile(path.join(run.path,'apparmor_restrict_unprivileged_userns'),String(apparmor));
        await fs.writeFile(path.join(run.path,'unprivileged_userns_clone'),String(clone));
      }
      const result=spawnSync(launcher,args,{cwd:run.path,encoding:'utf8',env:{...process.env,CHROME_DEVEL_SANDBOX:'./untrusted'}});
      assert.equal(result.status,42,result.stderr);
      const prefix=fallback?[path.join(run.path,'resources/app/portable-browser.mjs'),'/bin/sh']:[];
      assert.equal(result.stdout,[...prefix,...args].join('\n')+'\n');
      assert.equal(result.stderr.includes('local workbench'),fallback);
      assert.doesNotMatch(result.stderr,/--no-sandbox|sudo|chmod/);
    }
  });

test('portable desktop entry scripts handle spaces, preserve defaults and uninstall idempotently',
  {skip:process.platform==='win32'},async()=>{
    await using run=await createTestRun('portable desktop entry-');
    const bundle=path.join(run.path,'Arachne portable bundle');
    const linuxDir=new URL('../release-support/linux/',import.meta.url);
    await fs.mkdir(path.join(bundle,'resources/app'),{recursive:true});
    await fs.mkdir(path.join(bundle,'resources/linux'),{recursive:true});
    await fs.writeFile(path.join(bundle,'arachne-desktop'),'#!/bin/sh\nexit 0\n',{mode:0o755});
    await fs.writeFile(path.join(bundle,'resources/app/arachne.png'),'png');
    for(const name of ['com.arachne.Workbench.desktop','com.arachne.Workbench.xml','desktop-entry-paths.sh'])
      await fs.copyFile(new URL(name,linuxDir),path.join(bundle,'resources/linux',name));
    for(const name of ['install-desktop-entry.sh','uninstall-desktop-entry.sh'])
      await fs.copyFile(new URL(name,linuxDir),path.join(bundle,name));
    for(const name of ['install-desktop-entry.sh','uninstall-desktop-entry.sh'])
      await fs.chmod(path.join(bundle,name),0o755);

    const dataHome=path.join(run.path,'xdg data');
    const mimeapps=path.join(dataHome,'applications/mimeapps.list');
    await fs.mkdir(path.dirname(mimeapps),{recursive:true});
    const originalMimeapps='[Default Applications]\napplication/x-arachne-project=existing.desktop\n';
    await fs.writeFile(mimeapps,originalMimeapps);
    const env={...process.env,XDG_DATA_HOME:dataHome};

    const runScript=name=>spawnSync(path.join(bundle,name+'-desktop-entry.sh'),[],{encoding:'utf8',env});
    const install=runScript('install');
    assert.equal(install.status,0,install.stderr);
    const desktopDst=path.join(dataHome,'applications/com.arachne.Workbench.desktop');
    const iconDst=path.join(dataHome,'icons/hicolor/512x512/apps/com.arachne.Workbench.png');
    const mimeDst=path.join(dataHome,'mime/packages/com.arachne.Workbench.xml');
    const desktopText=await fs.readFile(desktopDst,'utf8');
    assert.ok(desktopText.includes(`Exec="${bundle}/arachne-desktop" %f\n`),desktopText);
    await fs.access(iconDst);
    await fs.access(mimeDst);
    assert.equal(await fs.readFile(mimeapps,'utf8'),originalMimeapps);

    // Reinstall is safe, but an edited entry must survive both scripts.
    const reinstall=runScript('install');
    assert.equal(reinstall.status,0,reinstall.stderr);
    const edited=desktopText+'# user edit\n';
    await fs.writeFile(desktopDst,edited);
    for(const action of ['install','uninstall']){
      assert.equal(runScript(action).status,1);
      assert.equal(await fs.readFile(desktopDst,'utf8'),edited);
      await fs.access(iconDst);
      await fs.access(mimeDst);
    }
    await fs.writeFile(desktopDst,desktopText);

    // Uninstall twice to verify idempotency and that mimeapps.list stays intact.
    for(let i=0;i<2;i++){
      const uninstall=runScript('uninstall');
      assert.equal(uninstall.status,0,uninstall.stderr);
    }
    for(const dst of [desktopDst,iconDst,mimeDst]){
      await assert.rejects(()=>fs.access(dst),{code:'ENOENT'});
    }
    assert.equal(await fs.readFile(mimeapps,'utf8'),originalMimeapps);

    // A different installation may already own one of the same paths.
    await fs.writeFile(iconDst,'existing');
    for(const action of ['install','uninstall']){
      assert.equal(runScript(action).status,1);
      assert.equal(await fs.readFile(iconDst,'utf8'),'existing');
      await assert.rejects(fs.access(desktopDst),{code:'ENOENT'});
    }
  });
