import {spawn} from 'node:child_process';
import {blenderExecutable} from '../blender-runtime.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {DATA,ROOT} from '../store.mjs';

await new Promise((resolve,reject)=>{
  const command=spawn(paintToolsExecutable(),['seed-legacy-demo',ROOT,DATA,blenderExecutable(),new Date().toISOString()],
    {windowsHide:true,detached:process.platform==='win32',stdio:['pipe','inherit','inherit']});
  command.once('error',reject);
  command.once('close',code=>code===0?resolve():reject(Error('无法准备旧版示例模型')));
});
console.log('示例模型已就绪。');
