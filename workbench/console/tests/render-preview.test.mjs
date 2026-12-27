import test from 'node:test';
import assert from 'node:assert/strict';
import {openRenderPreview,serveRenderPreview} from '../render-preview.mjs';
import {renderPhase} from '../public/render-result-viewer.mjs';

function read(project,id,tag){
  const response={headers:{},
    setHeader(key,value){this.headers[key]=value;},
    writeHead(status,headers){this.status=status;Object.assign(this.headers,headers);},
    end(body){this.body=body;}
  };
  serveRenderPreview({headers:{'if-none-match':tag}},response,project,id);
  return response;
}

test('preview demand expires, frames are scoped to one attempt and never go backwards',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const a=openRenderPreview('a','job');
  t.after(()=>a.close());
  assert.equal(a.wanted(),false);
  assert.equal(read('b','job').status,204);
  assert.equal(read('a','other').status,204);
  assert.equal(a.wanted(),false);
  assert.equal(read('a','job').status,204);
  assert.equal(a.wanted(),true);
  const first=Buffer.from('first'),second=Buffer.from('second');
  a.publish(9,first,1,2);
  assert.equal(a.wanted(),false);
  assert.equal(a.wanted(true),true);
  a.publish(8,second,1,2);
  const r=read('a','job');
  assert.equal(r.body,first);
  assert.equal(r.headers['X-Render-Sample'],9);
  assert.equal(r.headers['Cache-Control'],'no-store');
  assert.equal(read('a','job',r.headers.ETag).status,304);
  t.mock.timers.tick(500);
  assert.equal(a.wanted(),true);
  a.publish(1,second,2,2);
  a.publish(10,first,1,2);
  const fresh=read('a','job',r.headers.ETag);
  assert.equal(fresh.status,200);
  assert.equal(fresh.body,second);
  assert.equal(fresh.headers['X-Render-Band'],'2/2');
  t.mock.timers.tick(4000);
  assert.equal(a.wanted(true),false);
  const retry=openRenderPreview('a','job');
  t.after(()=>retry.close());
  a.close();
  assert.equal(read('a','job').status,204);
  assert.equal(retry.wanted(),true);
  retry.publish(4,first);
  assert.equal(read('a','job').body,first);
  retry.close();
  assert.equal(read('a','job').status,204);
});

test('render result reports real work before, during and after sampling',()=>{
  const label=progress=>renderPhase({status:'running',progress});
  assert.equal(label({phase:'bake',completed:1,total:8}),'合成贴图 1 / 8');
  assert.equal(label({phase:'sample',sample:64,total:2048}),'采样 64 / 2048');
  assert.equal(label({phase:'denoise'}),'降噪');
  assert.equal(renderPhase({status:'cancelled',progress:{phase:'sample'}}),'');
});
