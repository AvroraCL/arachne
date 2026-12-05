import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import metadata from '../release-support/windows/app.json' with {type:'json'};
import {windowsSigning} from './windows-signing.mjs';
import {APP_VERSION,PACKAGE_VERSION} from '../public/app-version.mjs';

const root=path.resolve(import.meta.dirname,'..');
const output=path.resolve(process.env.ARACHNE_PACKAGE_OUTPUT_DIR||path.join(root,'release'));
const bundle=path.join(output,metadata.productName+'-'+APP_VERSION+'-windows-x64');
const installer=bundle+'-setup.exe';
await fs.access(path.join(bundle,'Arachne.exe'));
const pending=installer+'.'+randomUUID()+'.tmp.exe';
const [release,prerelease]=PACKAGE_VERSION.split('-');
const buildNumber=prerelease?.match(/(?:^|\.)(\d+)$/)?.[1]??'0';
const productVersion=release+'.'+buildNumber;
const option=process.platform==='win32'?'/':'-';
try{
  const signer=windowsSigning();
  if(signer)signer.verify(path.join(bundle,'Arachne.exe'));
  execFileSync(process.env.ARACHNE_MAKENSIS||'makensis',[
    option+'V2',option+'INPUTCHARSET','UTF8',option+'DVERSION='+APP_VERSION,option+'DPRODUCT_VERSION='+productVersion,
    option+'DBUNDLE_FILES='+path.join(bundle,'*'),option+'DAPP_ICON='+path.join(bundle,'resources','app','arachne.ico'),
    ...(signer?[option+'DSIGN_NODE='+process.execPath,option+'DSIGN_SCRIPT='+path.join(root,'scripts/windows-signing.mjs')]:[]),
    option+'DPRODUCT_NAME='+metadata.productName,option+'DOUTPUT='+pending,path.join(root,'release-support/windows/installer.nsi')
  ],{stdio:'inherit',windowsHide:true});
  if(signer)signer.sign(pending);
  const hash=createHash('sha256');
  for await(const part of createReadStream(pending))hash.update(part);
  await fs.rename(pending,installer);
  await fs.writeFile(installer+'.sha256',hash.digest('hex')+'  '+path.basename(installer)+'\n');
  console.log(installer);
}finally{await fs.rm(pending,{force:true});}
