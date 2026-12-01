import {spawnBlenderWorker} from '../owned-worker.mjs';
import {DATA} from '../store.mjs';

await new Promise((resolve,reject)=>{
  const command=spawnBlenderWorker('seed',[DATA,new Date().toISOString()],{stdio:['pipe','inherit','inherit']});
  command.once('error',reject);
  command.once('close',code=>code===0?resolve():reject(Error('无法准备旧版示例模型')));
});
console.log('示例模型已就绪。');
