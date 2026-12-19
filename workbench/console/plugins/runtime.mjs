import fs from 'node:fs';
import path from 'node:path';

const here=path.resolve(import.meta.dirname,'..');
function ordinary(file){
  try{return fs.lstatSync(file).isFile()?file:undefined;}catch{return undefined;}
}

// A released desktop selects only its own browser, Python and the managed Blender
// cache. No probe of PATH, registry, installed applications, or user scripts.
export function pluginRuntime(consoleRoot=here,env=process.env,platform=process.platform){
  const workspace=path.resolve(consoleRoot,'../..'),resources=path.dirname(workspace);
  const desktop=path.basename(workspace)==='workspace'&&path.basename(resources).toLowerCase()==='resources';
  const root=path.join(desktop?resources:consoleRoot,'runtime');
  const browserName=platform==='win32'?'chrome-headless-shell.exe':'chrome-headless-shell';
  const blender=!desktop?env.ARACHNE_BLENDER:undefined;
  const browser=ordinary(path.join(root,'browser',browserName))||(!desktop?env.ARACHNE_BROWSER:undefined);
  const python=ordinary(path.join(root,'python',platform==='win32'?'python.exe':'python3'))||
    (!desktop?env.ARACHNE_PLUGIN_PYTHON:undefined);
  return {desktop,root,blender,browser,python};
}

// A separately provisioned venv belongs to exactly one trusted package build.
// Never search PATH for an interpreter on a packaged desktop.
export function extensionPython(digest,home,platform=process.platform){
  if(!/^[a-f0-9]{64}$/.test(digest))return;
  const root=path.join(home,'.arachne','aep-python',digest);
  return ordinary(path.join(root,platform==='win32'?'Scripts/python.exe':'bin/python'));
}
