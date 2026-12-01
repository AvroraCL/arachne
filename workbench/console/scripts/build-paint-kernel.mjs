// The existing Windows CI entry point forwards to the Rust builder.
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const manifest=fileURLToPath(new URL('../native-paint/build-tools/Cargo.toml',import.meta.url));
const result=spawnSync('cargo',['run','--locked','--quiet','--manifest-path',manifest,'--','native',...process.argv.slice(2)],
  {stdio:'inherit',windowsHide:true});
if(result.error)throw result.error;
process.exitCode=result.status??1;
