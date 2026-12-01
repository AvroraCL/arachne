import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import path from 'node:path';

const root=path.resolve(import.meta.dirname,'..');
const [action]=process.argv.slice(2);

function run(executable,args){
  execFileSync(executable,args,{cwd:root,stdio:'inherit',windowsHide:true});
}

function setup(){
  const npm=process.env.npm_execpath;
  if(!npm)throw Error('请在仓库根目录运行 npm run setup:win。');
  run(process.execPath,[npm,'ci']);
  run('cargo',['run','--locked','--quiet','--manifest-path','native-paint/build-tools/Cargo.toml','--','native']);
  run(process.execPath,['scripts/seed-native-demo.mjs']);
}

async function start(){
  if(!existsSync(path.join(root,'node_modules','three','package.json'))||
     !['.demo-native','.demo'].some(folder=>existsSync(path.join(root,folder,'project.json')))){
    throw Error('首次运行请先在仓库根目录执行 npm run setup:win。');
  }
  await import('../server.mjs');
}

try{
  if(process.platform!=='win32')throw Error('这个命令用于 Windows。macOS 请使用 npm start。');
  if(Number(process.versions.node.split('.')[0])<24)throw Error('请安装 Node.js 24 或更新版本。');
  if(action==='setup')setup();
  else if(action==='start')await start();
  else throw Error('请使用 npm run setup:win 或 npm run start:win。');
}catch(error){
  console.error(error.message);
  process.exitCode=1;
}
