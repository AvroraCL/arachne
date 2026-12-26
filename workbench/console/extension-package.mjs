// AEP packages are inert until approved. Files have flat portable names.
// The signature covers the exact UTF-8 payload, including all entry bytes.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createPublicKey,sign,verify} from 'node:crypto';
import {spawn} from 'node:child_process';
import {RELEASE_TAG} from './public/app-version.mjs';
import {asset,ensure,sha,readJson} from './update-format.mjs';
import {compatibility} from './plugins/compatibility.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';

export const limit=32*1024**2;
export const components={
  'serial-ocr':['serial-ocr.mjs','serial-ocr-worker.mjs','serial-ocr-loader.mjs','serial-ocr.wasm'],
  'neural-render':['neural-render.mjs','neural-render.wasm'],
  physics:['physics-lab.mjs','physics-worker.mjs','physics.wasm'],
  mmd:['mmd-dialog.mjs'],
  'wt-assist':['wt-assist.mjs','wt-assist.css','wt-assist-core.mjs','wt-assist-worker.mjs'],
  'wt-protect':['wt-protect.mjs','wt-protect.css','wt-original-source.mjs','wt-protect-worker.mjs'],
  video:['composition-studio.mjs','composition-engine.mjs','composition-scene.mjs','composition-viewport.mjs',
    'composition-studio.css','interlace-renderer.mjs','interlace-shaders.mjs'],
  'wt-skin':['chromove-skin.mjs','chromove-skin.css','chromove-wt-plan.mjs','chromove-wt-archive.mjs','chromove-skin-worker.mjs',
    'wt-fleet.mjs','wt-fleet-files.mjs','wt-fleet-preview.mjs'],
  'art-ballot':['chromove-ballot.mjs','chromove-ballot.css'],
  'photo-studio':['chromove-studio.mjs','chromove-studio.css','chromove-studio-renderer.mjs','chromove-board-layout.mjs'],
  agent:['agent-panel.mjs','agent.css']
};
export function portable(name){
  return typeof name==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/.test(name)&&!name.endsWith('.')&&
    !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(name);
}
export async function makePackage(manifest,folder,names,key){
  const files=Object.create(null);
  for(const name of names){
    const file=path.join(typeof folder==='string'?folder:folder(name),name);
    ensure(portable(name)&&(await fs.lstat(file)).isFile(),'插件仅支持普通文件');
    files[name]=(await fs.readFile(file)).toString('base64');
  }
  const payload=JSON.stringify({manifest,files}),digest=sha(payload);
  const signed=key?{key:createPublicKey(key).export({format:'pem',type:'spki'}),signature:sign(null,Buffer.from(payload),key).toString('base64')}:{};
  const bytes=JSON.stringify({payload,digest,...signed});
  ensure(Buffer.byteLength(bytes)<=limit,'插件包超过 32 MiB');
  return bytes;
}
export async function packDirectory(folder,key){
  const manifest=await readJson(path.join(folder,'manifest.json'));
  await nativePolicy({manifest});
  return makePackage(manifest,folder,[...new Set([manifest.panel,manifest.executable].filter(Boolean))],key);
}
export function unpack(bytes){
  ensure(Buffer.byteLength(bytes)<=limit,'插件包超过 32 MiB');
  const {payload,digest,key,signature}=JSON.parse(bytes);
  ensure(typeof payload==='string'&&digest===sha(payload),'插件摘要不符');
  let signer=null;
  if(key!==undefined||signature!==undefined){
    ensure(typeof key==='string'&&typeof signature==='string','插件签名不完整');
    const pub=createPublicKey(key);
    ensure(pub.asymmetricKeyType==='ed25519'&&verify(null,Buffer.from(payload),pub,Buffer.from(signature,'base64')),'插件签名无效');
    signer=sha(pub.export({format:'der',type:'spki'}));
  }
  const {manifest,files}=JSON.parse(payload);
  ensure(manifest&&typeof manifest==='object'&&!Array.isArray(manifest),'插件缺少清单');
  ensure(files&&typeof files==='object'&&!Array.isArray(files)&&Object.keys(files).length<=128,'插件文件列表无效');
  const seen=new Set();
  for(const [name,b64] of Object.entries(files)){
    ensure(portable(name)&&!seen.has(name.toLowerCase())&&typeof b64==='string'&&
      Buffer.from(b64,'base64').toString('base64')===b64,'插件文件名或数据无效');
    seen.add(name.toLowerCase());
  }
  for(const entry of [manifest.executable,manifest.panel])if(entry!=null)
    ensure(portable(entry)&&Object.hasOwn(files,entry),'找不到插件入口');
  if(manifest.panel)ensure(files[manifest.panel].length<=1024*1024,'面板文件过大');
  return {digest,signer,manifest,files};
}
export async function nativePolicy(input,signal){
  compatibility(input.manifest?.requires);
  return new Promise((resolve,reject)=>{
    const child=spawn(paintToolsExecutable(),['aep'],{windowsHide:true,signal});
    let text='',err='';
    child.stdout.setEncoding('utf8').on('data',s=>text+=s);
    child.stderr.setEncoding('utf8').on('data',s=>err+=s);
    child.on('error',reject);
    child.on('close',code=>{
      if(code!==0)return reject(Error(err.trim()||'插件验证失败'));
      try{resolve(JSON.parse(text));}catch(e){reject(e);}
    });
    child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(input));
  });
}
export async function bundled(root,id,key){
  const manifest=await readJson(path.join(root,'extensions',id,'manifest.json'));
  return makePackage(manifest,path.join(root,'public'),components[id],key);
}
export async function stagePackages(root,target,{lean=false,key,platform}={}){
  ensure(path.resolve(root)!==path.resolve(target),'需要独立的打包目录');
  // The server imports this host even in lean builds. All desktop platforms
  // use this staging step. Installed plugins and vendor runtimes live elsewhere.
  await fs.cp(path.join(root,'plugins'),path.join(target,'plugins'),{recursive:true,
    filter:file=>!['.DS_Store','__pycache__'].includes(path.basename(file))&&!file.endsWith('.pyc')});
  const out=path.join(target,'extensions');
  await fs.mkdir(out,{recursive:true});
  const index={};
  for(const [id,files] of Object.entries(components)){
    const data=await bundled(root,id,key);
    const {manifest,digest,signer}=unpack(data);
    const url=platform?'https://github.com/AvroraCL/arachne/releases/download/'+RELEASE_TAG+'/'+asset('stable',platform)+'-'+id+'.arcplugin':undefined;
    index[id]={manifest,digest,signer,url};
    const output=path.join(out,id+'.arcplugin');
    if(lean)await fs.rm(output,{force:true});
    else await fs.writeFile(output,data);
    for(const name of files)await fs.rm(path.join(target,'public',name),{force:true});
  }
  await fs.writeFile(path.join(out,'catalog.json'),JSON.stringify(index));
}
// The desktop update signature covers the complete bundled catalog and packages.
// A separately distributed add-on gets its own signature using the same release key.
export async function releaseExtensions(folder,output,key,prefix){
  const catalog=await readJson(path.join(folder,'catalog.json')).catch(e=>{if(e.code!=='ENOENT')throw e;});
  if(!catalog)return;
  const index=[];
  for(const [id,offer] of Object.entries(catalog)){
    ensure(Object.hasOwn(components,id));
    const file=path.join(folder,id+'.arcplugin');
    const raw=await fs.readFile(file,'utf8').catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(!raw)continue;
    const pkg=unpack(raw);ensure(pkg.digest===offer.digest);
    const {payload,digest}=JSON.parse(raw);
    const signed={payload,digest,key:createPublicKey(key).export({type:'spki',format:'pem'}),
      signature:sign(null,Buffer.from(payload),key).toString('base64')};
    const name=prefix+'-'+id+'.arcplugin';
    await fs.writeFile(path.join(output,name),JSON.stringify(signed),{flag:'wx'});
    index.push({id,name:pkg.manifest.name,version:pkg.manifest.version,digest,
      url:'https://github.com/AvroraCL/arachne/releases/latest/download/'+name});
  }
  if(index.length)await fs.writeFile(path.join(output,prefix+'-extensions.json'),JSON.stringify(index),{flag:'wx'});
}
