import os from 'node:os';
import path from 'node:path';
import {callProjectKernel} from './project-transaction.mjs';

const windows=process.platform==='win32';

export function callPathKernel(operation,args,message){
  const result=callProjectKernel('workspace_paths_call',operation,Buffer.from(JSON.stringify(args)),bytes=>JSON.parse(bytes.toString('utf8')));
  if(result===undefined)throw Error(message);
  return result;
}

export function desktopUserRoot(env=process.env){
  const home=os.homedir();
  const defaultRoot=process.platform==='win32'
    ?path.join(env.LOCALAPPDATA||path.join(home,'AppData','Local'),'Arachne','Workbench')
    :path.join(home,'Library/Application Support/Arachne/Public Workbench');
  return path.resolve(env.ARACHNE_USER_DATA_DIR||defaultRoot);
}

export function dataDirectory(root,env=process.env){
  const external=env.ARACHNE_ALLOW_EXTERNAL_DATA==='1',configured=env.ARACHNE_DATA_DIR;
  const data=path.resolve(configured||path.join(root,'data'));
  const error=callPathKernel(2,[windows,root,data,external,Boolean(configured&&path.isAbsolute(configured))],'数据目录无效');
  if(error)throw Error(error);
  return data;
}

export function checkedRootAliases(values,current=null){
  return callPathKernel(3,[windows,values,current],'安装路径记录无效');
}
