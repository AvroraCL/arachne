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
