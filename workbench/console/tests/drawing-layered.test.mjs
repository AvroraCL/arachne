import assert from 'node:assert/strict';
import test from 'node:test';
import {layeredChoices,layeredFormat,layeredOutput} from '../public/drawing-layered.mjs';

test('layered drops accept generic desktop MIME and OpenRaster drag previews, never plain bitmaps',()=>{
  assert.equal(layeredFormat({name:'标志.OrA',type:'application/octet-stream'}),'ora');
  assert.equal(layeredFormat({name:'分层.PSD',type:''}),'psd');
  assert.equal(layeredFormat({type:'image/openraster'}),'ora');
  assert.equal(layeredFormat({type:'image/vnd.adobe.photoshop'}),'psd');
  for(const item of [null,{name:'cover.psd.png'},{name:'x.orax'},{type:'image/png'}])
    assert.equal(layeredFormat(item),null);
});

test('both copy entries announce the output space and route to separate native formats',()=>{
  const entries=layeredChoices(format=>format);
  assert.deepEqual(entries.map(item=>item.label),['分层 PSD','分层 OpenRaster']);
  assert.deepEqual(entries.map(item=>item.run()),['psd','ora']);
  assert.match(entries[0].title,/位图蒙版可继续编辑/);
  assert.match(entries[1].title,/图层蒙版和效果按层转为像素/);
  assert.ok(entries.every(item=>item.shortcut==='8 位 sRGB'&&item.title.includes('转为像素')));
  assert.deepEqual(layeredChoices(()=>{},{bitDepth:16}).map(item=>item.shortcut),['16 位 sRGB','16 位 sRGB']);
});

test('layered exports preserve the board revision and never offer a download for stale or failed responses',async t=>{
  const origin={id:'demo',revision:17,documentId:'poster'};
  const signal=new AbortController().signal;
  const fetch=t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'/api/projects/demo/paint/image-layered-export');
    assert.equal(options.method,'POST');assert.equal(options.signal,signal);
    assert.deepEqual(JSON.parse(options.body),{revision:17,documentId:'poster',format:'ora'});
    return new Response('OK');
  });
  assert.equal(await (await layeredOutput(origin,'ora',signal)).text(),'OK');
  for(const status of [204,409]){
    fetch.mock.mockImplementationOnce(async()=>new Response(null,{status}));
    await assert.rejects(layeredOutput(origin,'psd',signal),/画板已变化/);
  }
  fetch.mock.mockImplementationOnce(async()=>Response.json({error:'不支持调整图层'},{status:400}));
  await assert.rejects(layeredOutput(origin,'ora',signal),/不支持调整图层.*PNG/);
  fetch.mock.mockImplementationOnce(async()=>new Response('Bad gateway',{status:502}));
  await assert.rejects(layeredOutput(origin,'ora',signal),/分层导出失败/);
});

test('original-profile copies require a matching confirmation from the workbench',async t=>{
  const origin={id:'demo',revision:3,documentId:'ink'};
  const fetch=t.mock.method(globalThis,'fetch',async(_url,options)=>{
    assert.equal(JSON.parse(options.body).colorSpace,'document');
    return new Response('P3',{headers:{'X-Paint-Color-Space':'display-p3'}});
  });
  const save=()=>layeredOutput(origin,'psd',new AbortController().signal,'display-p3');
  assert.equal(await (await save()).text(),'P3');
  for(const headers of [{},{'X-Paint-Color-Space':'srgb'}]){
    fetch.mock.mockImplementationOnce(async()=>new Response('converted',{headers}));
    await assert.rejects(save(),/未保留画板颜色配置/);
  }
});

test('off-board content is opt-in and requires an explicit delivery receipt',async t=>{
  const origin={id:'demo',revision:17,documentId:'poster'};
  const signal=new AbortController().signal;
  const fetch=t.mock.method(globalThis,'fetch',async(_url,options)=>{
    assert.equal(JSON.parse(options.body).keepPlaced,true);
    return new Response('OK',{headers:{'X-Paint-Kept-Placed':'2'}});
  });
  const kept=[];
  const save=()=>layeredOutput(origin,'ora',signal,undefined,count=>kept.push(count));
  assert.equal(await (await save()).text(),'OK');
  fetch.mock.mockImplementationOnce(async()=>new Response('old server'));
  await assert.rejects(save(),/原尺寸图层/);
  assert.deepEqual(kept,[2]);
});
