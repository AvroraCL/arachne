// End-to-end Linux live update rehearsal using an isolated local TLS feed and
// disposable Ed25519 keys. Never touches the repository tree or public releases.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {APP_VERSION} from '../public/app-version.mjs';
import {readJson} from '../update-format.mjs';
import {createTestRun} from './test-run-directory.mjs';

assert.equal(process.platform,'linux','需要 Linux 构建环境');
const baseInput=process.argv[2];
assert(baseInput,'用法：node tests/linux-update-rehearsal-ci.mjs <base-resources-dir>');
const baseResources=path.resolve(baseInput);
const consoleRoot=path.resolve(import.meta.dirname,'..');
const nativeSrc=path.join(consoleRoot,'native-paint');
const baseInfo=await readJson(path.join(baseResources,'build-info.json'));
assert.equal(baseInfo.platform,'linux-x64');
assert.equal(baseInfo.version,APP_VERSION);

const [major,minor,patch]=APP_VERSION.split('-')[0].split('.').map(Number);
assert(Number.isInteger(major)&&Number.isInteger(minor)&&Number.isInteger(patch),'无法递增版本号：'+APP_VERSION);
const nextVersion=`${major}.${minor}.${patch+1}`;
const nextAppVersionModule=`export const APP_VERSION='${nextVersion}';\nexport const PACKAGE_VERSION='${nextVersion}';\nexport const RELEASE_TAG='v'+APP_VERSION;\n`;

await using tmp=await createTestRun('linux-update-rehearsal-');
const nextSrc=path.join(tmp.path,'next-src/workbench/console');
const nextResources=path.join(tmp.path,'next/resources');
const nextConsole=path.join(nextResources,'workspace/workbench/console');
const sharedTarget=path.resolve(process.env.CARGO_TARGET_DIR||path.join(nativeSrc,'target'));

console.log(`Preparing disposable ${baseInfo.version} -> ${nextVersion} candidate`);
// Preserve the relative paths used by the Rust kernel and CLI at compile time.
for(const rel of ['public','../../manual/src/teaching.rs','../../manual/en/teaching.md','../../manual/zh/teaching.md']){
  await fs.cp(path.join(consoleRoot,rel),path.join(nextSrc,rel),{recursive:true});
}
await fs.cp(nativeSrc,path.join(nextSrc,'native-paint'),{
  recursive:true,
  filter:src=>{
    const rel=path.relative(nativeSrc,src);
    if(!rel)return true;
    const first=rel.split(path.sep)[0];
    return first!=='target'&&rel!=='build-tools/target';
  }
});
await fs.writeFile(path.join(nextSrc,'public/app-version.mjs'),nextAppVersionModule);

await fs.cp(baseResources,nextResources,{recursive:true});
await fs.writeFile(path.join(nextConsole,'public/app-version.mjs'),nextAppVersionModule);
execFileSync('cargo',[
  'run','--locked','--quiet',
  '--manifest-path',path.join(nextSrc,'native-paint/build-tools/Cargo.toml'),
  '--','native',nextConsole
],{
  cwd:nextSrc,
  env:{...process.env,CARGO_TARGET_DIR:sharedTarget},
  stdio:'inherit'
});

const nextInfo={
  ...baseInfo,
  version:nextVersion,
  packageVersion:nextVersion,
  buildId:randomUUID(),
  created:new Date().toISOString()
};
await fs.writeFile(path.join(nextResources,'build-info.json'),JSON.stringify(nextInfo));

const browser=process.env.ARACHNE_BROWSER||path.join(baseResources,'runtime/browser/chrome-headless-shell');
execFileSync(process.execPath,[
  path.join(import.meta.dirname,'update-release-rehearsal.mjs'),
  baseResources,
  nextResources
],{
  cwd:consoleRoot,
  env:{...process.env,ARACHNE_BROWSER:browser},
  stdio:'inherit',
  timeout:600000
});
console.log(`PASS Linux live update rehearsal ${baseInfo.version} -> ${nextVersion}`);
