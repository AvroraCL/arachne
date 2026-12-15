// Called by the CLI only while it holds the workbench data-directory lock.
import {registry} from './plugins/registry.mjs';
import {activatePackagedProfile,bundledPlugins} from './plugins/bundled.mjs';
import {createAgent} from './plugins/agent/index.mjs';
import {aepCatalog} from './plugins/agent/aep.mjs';
import {openExtensions} from './extension-manager.mjs';
import {errorInfo,protocol} from './plugins/agent/protocol.mjs';

const data=process.env.ARACHNE_DATA_DIR;
try{
  if(!data)throw Error('未选择工作台数据目录');
  let payload='';
  process.stdin.setEncoding('utf8');
  for await(const part of process.stdin){
    payload+=part;
    if(payload.length>3*1024**2)throw Error('请求超过 3 MiB');
  }
  await activatePackagedProfile({data,offline:true});
  const store=registry(data,bundledPlugins());
  const extensions=aepCatalog(await openExtensions(import.meta.dirname,data));
  const agent=createAgent({data,store,online:false,extensions});
  process.stdout.write(JSON.stringify(await agent.dispatch(JSON.parse(payload))));
  await agent.stop();
}catch(e){
  process.stdout.write(JSON.stringify({protocol,online:false,passed:false,error:errorInfo(e)}));
}
