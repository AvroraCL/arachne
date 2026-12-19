import test from 'node:test';
import assert from 'node:assert/strict';
import {convertMarkingUnits,layoutMarking,planArrangement} from '../public/uv-selection-geometry.mjs';
import {markingLayer,markRequest,markEdits} from '../public/marking-layer.mjs';
import {flattenCommands} from '../public/editor-commands.mjs';

const input={region:[.1,.2,.7,.5],mm:[200,80],mark:{kind:'frame',unit:'mm',size:[160,60],cut:4,line:2}};

test('毫米转百分比按两个轴分别换算，轮廓和内孔保持一致',()=>{
  const before=layoutMarking(input);
  const mark=convertMarkingUnits(input,'%');
  assert.deepEqual(mark.size,[80,75]);
  assert.equal(mark.line,2.5);
  assert.deepEqual(layoutMarking({...input,mark}).stroke.regions,before.stroke.regions);
  assert.equal(before.stroke.regions[0].length,2);
  assert.deepEqual(convertMarkingUnits({...input,mark},'mm'),input.mark);
  assert.throws(()=>layoutMarking({...input,mm:undefined}));
  assert.throws(()=>layoutMarking({...input,mark:{...input.mark,size:[201,60]}}));
  const px=markRequest(input,convertMarkingUnits(input,'px'));
  assert.equal(px.mm,undefined);
  assert.deepEqual(layoutMarking(px).stroke.rect.map(x=>x.toFixed(5)),before.stroke.rect.map(x=>x.toFixed(5)));
});

test('只转换单一 UV 蒙版，禁止直接改动已重排的旧坐标',()=>{
  const plan=layoutMarking(input),{stroke}=plan;
  const layer={id:'id',kind:'fill',name:'A',maskBase:0,maskStrokes:[stroke,{}],channels:{color:true},values:{color:'#abcdef'}};
  assert.equal(markingLayer(layer,{},'A').convert,false);
  const paint={uvTransfers:[{material:'A',layers:[{id:'id',strokes:1}]}]};
  assert.ok(markingLayer(layer,paint,'A').blocked);
  assert.ok(!markingLayer(layer,paint,'B').blocked);
  const [edit]=markEdits({targets:[{plan}],title:'A',color:'#abcdef',layer,convert:false});
  assert.equal(edit.op,'updateMark');
  assert.equal(edit.id,'id');
  assert.equal(edit.patch,undefined);
  const raw={...stroke};delete raw.marking;
  assert.equal(markingLayer({...layer,maskStrokes:[raw,{}]}, {},'A'),null);
  assert.equal(markingLayer({...layer,maskStrokes:[raw]}, {},'A').convert,true);
});

test('同一分布算法按顺序计算不等宽间隙，保留固定参照',()=>{
  const solve=action=>planArrangement({bounds:[[8,12],[0,2],[4,5]],action,gap:2,anchor:2}).moves;
  assert.deepEqual(solve('space'),[0,0,.5]);
  assert.deepEqual(solve('centers'),[0,0,1]);
  assert.deepEqual(solve('fixed'),[-1,0,0]);
  assert.deepEqual(solve('start'),[-8,0,-4]);
  assert.throws(()=>planArrangement({bounds:[[0,1]],action:'space'}));
});

test('参数化图形可用新旧名称和英文关键词搜索',()=>{
  const [action]=flattenCommands([['材质',[{label:'新建参数化图形…',run(){}}]]]);
  for(const term of ['参数化图形','精密标识','marking','parametric shape'])assert.ok(action.search.includes(term));
});

test('命令搜索保留所在菜单、快捷键和英文名称，跳过禁用子菜单',()=>{
  const run=()=>{};
  const actions=flattenCommands([['网格',[{label:'法线',children:[{label:'翻转法线',shortcut:'Alt N',run}]},
    {label:'不可执行',enabled:false,children:[{label:'删除',run}]}]]]);
  assert.equal(actions.length,1);
  assert.equal(actions[0].run,run);
  assert.equal(actions[0].group,'网格 › 法线');
  assert.match(actions[0].search,/normal/i);
  assert.match(actions[0].search,/Alt\+N/);
});

test('材质预览优先处理编辑，取消排队请求，释放未响应的旧请求',async()=>{
  const {materialScheduler}=await import('../public/material-preview-requests.mjs');
  const order=[],pending=new Map();
  const send=materialScheduler(url=>new Promise(resolve=>{order.push(url);pending.set(url,resolve);}),1);
  const a=new AbortController(),b=new AbortController();
  const first=send('first',{signal:a.signal}),skipped=send('skip',{signal:b.signal});
  const normal=send('normal',{}),draft=send('edit',{},2);
  assert.deepEqual(order,['first']);
  b.abort();a.abort();
  await Promise.all([assert.rejects(first,{name:'AbortError'}),assert.rejects(skipped,{name:'AbortError'})]);
  assert.deepEqual(order,['first','edit']);
  pending.get('first')('late');await Promise.resolve();
  assert.equal(order.length,2);
  pending.get('edit')('active');assert.equal(await draft,'active');
  pending.get('normal')('cached');assert.equal(await normal,'cached');
  assert.deepEqual(order,['first','edit','normal']);
});

test('尚未满足条件的命令只能执行准备步骤',()=>{
  let prepared=false;
  const actions=flattenCommands([['网格',[{label:'挤出面区域',enabled:false,reason:'选择面',
    run(){assert.fail('不能在未选面时执行挤出');},prepare(){prepared=true;}},
    {label:'不可用',enabled:false,run(){}}]]]);
  assert.equal(actions.length,1);assert.equal(actions[0].reason,'选择面');
  assert.match(actions[0].search,/extrude/);actions[0].run();assert.ok(prepared);
});
