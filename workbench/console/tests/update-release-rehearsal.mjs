// Exercise an actual installed supervisor with disposable keys. Never edit the
// original installation, publish a test signature, or sign a broken runtime
// with the project's production key.
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createTestRun} from './test-run-directory.mjs';
import {compare,readJson} from '../update-format.mjs';
import {buildUpdate} from '../scripts/build-update.mjs';

const base=path.resolve(process.argv[2]),candidate=path.resolve(process.argv[3]);
const original=await readJson(path.join(base,'build-info.json'));
const next=await readJson(path.join(candidate,'build-info.json'));
const platforms={
  win32:{platform:'windows-x64',resources:'resources',native:'arachne_paint.dll'},
  darwin:{platform:'macos-arm64',resources:'Resources',native:'libarachne_paint.dylib'},
  linux:{platform:'linux-x64',resources:'resources',native:'libarachne_paint.so'},
};
const target=platforms[process.platform];
assert(target,'不支持此桌面平台');
assert.equal(next.platform,target.platform);
assert.equal(original.platform,next.platform);
assert(compare(next.version,original.version)>0);
await using tmp=await createTestRun('upgrade-rehearsal-');
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const updateKey=publicKey.export({type:'spki',format:'pem'}).trim();
const installed=path.join(tmp.path,'installed');
const resources=path.join(installed,target.resources);
const source=path.join(tmp.path,'candidate');
if(process.platform==='win32'){
  // Windows runs the original Electron host as Node, including its sibling DLLs.
  assert.equal(path.basename(base).toLowerCase(),'resources');
  await fs.access(path.resolve(base,'../Arachne.exe'));
  await fs.cp(path.dirname(base),installed,{recursive:true});
}else await fs.cp(base,resources,{recursive:true});
await fs.cp(path.join(candidate,'workspace'),path.join(source,'workspace'),{recursive:true});
const stamp=(folder,info)=>fs.writeFile(path.join(folder,'build-info.json'),JSON.stringify({...info,updateKey}));
await stamp(resources,original);
await stamp(source,next);
const good=await buildUpdate(source,path.join(tmp.path,'valid'),'stable',privateKey,'Upgrade rehearsal');
await fs.writeFile(path.join(source,'workspace/workbench/console',target.native),'invalid runtime');
await stamp(source,{...next,buildId:randomUUID()});
const bad=await buildUpdate(source,path.join(tmp.path,'broken'),'stable',privateKey,'Recovery rehearsal');
for(const args of [['update-network-integration.mjs'],['update-desktop-integration.mjs',bad.archive]]){
  const [file,...optional]=args;
  execFileSync(process.execPath,[path.join(import.meta.dirname,file),resources,good.archive,...optional],
    {stdio:'inherit',timeout:300000});
}
