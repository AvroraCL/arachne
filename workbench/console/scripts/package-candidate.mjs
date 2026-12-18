import path from 'node:path';
import fs from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createPublicKey} from 'node:crypto';
import {ensure,readJson,digest} from '../update-format.mjs';
import {buildUpdate} from './build-update.mjs';
import {APP_VERSION} from '../public/app-version.mjs';

const targets={
  'darwin-arm64':{script:'scripts/package-macos.mjs',resources:'阿拉克涅.app/Contents/Resources',required:['.zip','.zip.sha256','.arcupdate','.json']},
  'win32-x64':{script:'scripts/package-windows.mjs',resources:'resources',required:['.zip','.zip.sha256','.arcupdate','.json','-setup.exe','-setup.exe.sha256']},
  'linux-x64':{script:'scripts/package-linux.mjs',resources:'resources',required:['.deb','.deb.sha256','.arcupdate','.json']},
};
const out=path.resolve(process.env.ARACHNE_PACKAGE_OUTPUT_DIR);
const target=targets[process.platform+'-'+process.arch];
ensure(target,'不支持此桌面平台');
if(process.argv[2]==='build'){
  ensure(createPublicKey(process.env.ARACHNE_UPDATE_PUBLIC_KEY).asymmetricKeyType==='ed25519','请配置 Ed25519 公钥');
  if(process.platform==='darwin'){
    const {registry}=await import('playwright-core/lib/server/registry/index');
    process.env.ARACHNE_PACKAGE_BROWSER??=path.dirname(registry.findExecutable('chromium-headless-shell').executablePath());
  }
  execFileSync(process.execPath,[target.script],{stdio:'inherit',env:{...process.env,ARACHNE_STAGE_CANDIDATE:'1'}});
}else if(process.argv[2]==='sign'){
  const roots=(await fs.readdir(out,{withFileTypes:true})).filter(d=>d.isDirectory());
  ensure(roots.length===1,'需要独立的候选目录');
  const resources=path.join(out,roots[0].name,target.resources);
  const host=await readJson(path.join(resources,'build-info.json'));
  ensure(host.version===APP_VERSION&&host.sourceCommit===process.env.GITHUB_SHA,'候选版本与源码不一致');
  const {archive}=await buildUpdate(resources,out,process.env.UPDATE_CHANNEL,process.env.ARACHNE_UPDATE_PRIVATE_KEY,process.env.UPDATE_NOTES);
  console.log('待人工审核',archive);
}else if(process.argv[2]==='seal'){
  // Public repositories expose Actions attachments. Upload only encrypted
  // copies. The review certificate is independent of the update signing key.
  const cert=path.join(out,'review.pem');
  ensure(process.env.ARACHNE_REVIEW_CERT,'缺少内部审核证书');
  await fs.writeFile(cert,process.env.ARACHNE_REVIEW_CERT+'\n',{flag:'wx'});
  const files=(await fs.readdir(out)).filter(name=>/\.(zip|deb|sha256|arcupdate|arcplugin|json|exe)$/.test(name));
  for(const suffix of target.required)
    ensure(files.some(name=>name.endsWith(suffix)),'候选文件缺失 '+suffix);
  for(const name of files){
    const src=path.join(out,name),dst=src+'.cms';
    execFileSync('openssl',['cms','-encrypt','-binary','-aes-256-cbc','-outform','DER','-in',src,'-out',dst,cert]);
    console.log(await digest(dst),path.basename(dst));
  }
}else throw Error('请选择 build、sign 或 seal');
