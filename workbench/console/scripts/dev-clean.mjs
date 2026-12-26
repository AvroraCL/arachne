// Developer checkouts only. Maintenance must never turn a successful build into a failure.
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const args=process.argv.slice(2);
const automatic=args.length===1&&args[0]==='--auto';
if(process.platform==='darwin'){
  const script=fileURLToPath(new URL('./dev-clean.py',import.meta.url));
  const result=spawnSync('/usr/bin/python3',['-I','-B',script,...args],{stdio:'inherit'});
  if(result.error)console.warn('跳过开发缓存维护',result.error.message);
  if(!automatic)process.exitCode=result.status??1;
}else if(!automatic)console.log('开发缓存维护目前仅支持 macOS。');
