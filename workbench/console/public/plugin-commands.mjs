import {mountPluginButtons,notify} from './plugin-buttons.mjs';
import {executeWorker} from './plugin-worker.mjs';

async function projects(signal){
  const r=await fetch('/api/projects',{signal,cache:'no-store'});
  if(!r.ok)throw Error('无法读取工程列表');
  return (await r.json()).map(({id,name,revision})=>({id,name,revision}));
}

function download(blob,name){
  const url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}

export async function runCommand(plugin,signal){
  const context={};
  if(plugin.permissions.includes('projects.list'))context.projects=await projects(signal);
  await executeWorker(plugin,{context,signal,download,notice:notify});
}

export function mountCommands(anchor){
  return mountPluginButtons({
    points:['workspace.command'],run:runCommand,
    add(button,plugin){
      button.dataset.pluginCommand=plugin.id;
      anchor.before(button);
    }
  });
}
