import {test} from 'node:test';
import assert from 'node:assert/strict';
import {transferReport} from '../public/model-transfer-report.mjs';

const base={material:'Porcelain',matched:5516,missed:0,removed:0,examples:[]};
test('clean migration previews do not include advice about missing faces',()=>{
  const report=transferReport([{...base,tiled:true}]);
  assert.match(report,/沿用原 UDIM/);
  assert.doesNotMatch(report,/检查|补绘|编号从/);
});
test('older preview receipts still identify the primitive and face',()=>{
  const report=transferReport([{...base,missed:1,examples:[[2,0,224]]}]);
  assert.match(report,/物体 #2，图元 #0，三角面 #224/);
  assert.doesNotMatch(report,/2\/0\/224|undefined/);
});
test('combine examples with the same cause but keep other locations separate',()=>{
  const overlap={object:'Dorsal',reason:'旧面重叠'};
  const report=transferReport([{...base,missed:10,examples:[[2,0,8],[2,0,9],[2,0,11],[2,1,8]],
    checks:[overlap,overlap,{...overlap,reason:'原 UV 映射不一致'},overlap]}],{Dorsal:'陶瓷\n上盖'});
  assert.match(report,/陶瓷 上盖（物体 #2），图元 #0，三角面 #8、#9　旧面重叠/);
  assert.match(report,/三角面 #11　原 UV 映射不一致/);
  assert.match(report,/图元 #1，三角面 #8　旧面重叠/);
  assert.match(report,/另有 6 面/);
});
test('put issues first without changing the original material receipt',()=>{
  const rows=[{...base,material:'Alloy'},{...base,missed:1,examples:[[2,0,224]]},{...base,material:'Signal'}];
  const report=transferReport(rows);
  assert.match(report.split('\n')[2],/^Porcelain/);
  assert.ok(report.indexOf('Alloy')<report.indexOf('Signal'));
  assert.equal(rows[0].material,'Alloy');
});
test('verified Blender reorder asks for confirmation without claiming changed geometry',()=>{
  const report=transferReport([base],{},true);
  assert.match(report,/Blender.*原工程顺序/);
  assert.doesNotMatch(report,/拓扑或 UV 已改变/);
});
test('Blender edit summary lists examples without splitting lines on model names',()=>{
  const edits=Object.fromEntries(Array.from({length:11},(_,i)=>[i,{object:'Part '+i,kind:i?'uv':'positions'}]));
  const report=transferReport([base],{'Part 0':'陶瓷\n上盖'},true,edits);
  assert.match(report,/陶瓷 上盖（物体 #0）.*顶点移动/);
  assert.match(report,/Part 1.*UV 调整/);
  assert.match(report,/另有 3 个物体/);
  assert.doesNotMatch(report,/Part 8/);
});
test('a verified slot move is distinct from a UV edit or changed face assignment',()=>{
  const report=transferReport([base],{},true,{3:{object:'Service',kind:'slots'}});
  assert.match(report,/Service.*恢复材质槽顺序，保留原分配/);
  assert.doesNotMatch(report,/顶点移动|UV 调整/);
});

test('coverage excludes old faces and never conceals a single miss',()=>{
  const report=transferReport([{...base,matched:99999,missed:1,removed:9000}]);
  assert.match(report,/99,999 \/ 100,000（>99.99%）/);
  assert.match(report,/未匹配 1 面，旧面未复用 9000/);
  assert.doesNotMatch(report,/100%/);
});
test('compact Blender summary retains UDIM and removed faces',()=>{
  const rows=[base,{...base,tiled:true,material:'Hull'},{...base,material:'Panel',removed:3}];
  const report=transferReport(rows,{},true);
  assert.match(report,/16,548 \/ 16,548（100%）/);
  assert.match(report,/Hull.*沿用原 UDIM/);
  assert.match(report,/Panel.*旧面未复用 3/);
  assert.doesNotMatch(report,/Porcelain.*匹配/);
});

test('rigging-only preview does not imply a paint transfer',()=>{
  const report=transferReport([],{},false,{},undefined,2);
  assert.match(report,/同步迁移 2 个物体的动画顶点绑定/);
  assert.match(report,/撤销/);
  assert.doesNotMatch(report,/图层|无待迁移|涂装|0 个材质/);
});

test('unassigned stacks are disclosed separately from transferred faces',()=>{
  const report=transferReport([base],{},false,{},undefined,undefined,['Porcelain.001','Spare\nSlot']);
  assert.match(report,/涉及 1 个材质/);
  assert.match(report,/保留未指派材质，不重投射：Porcelain.001、Spare Slot/);
  assert.doesNotMatch(report,/旧面未复用 [1-9]/);
});
