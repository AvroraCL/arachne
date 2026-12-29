import test from 'node:test';
import assert from 'node:assert/strict';
import {compileMaterialGraph,defaultMaterialGraph,makeNode} from '../public/material-graph.mjs';
import {materialLinkKey,muteMaterialWires} from '../public/material-graph-edit.mjs';
import {connectMaterialPorts,editMaterialLinks,copyMaterialNodes,pasteMaterialNodes,duplicateMaterialNodes,removeMaterialNodes,vacantMaterialPosition,parseMaterialClipboard,materialClipboardPrefix,startMaterialLinkDrag,materialLinkTargets,dropMaterialLink} from '../public/material-graph-edit.mjs';
import {defaultBrushGraph,evaluateBrushGraph} from '../public/paint-library.mjs';

test('muted wires retain their socket, disappear from evaluation and toggle back exactly',()=>{
  const graph=defaultMaterialGraph();
  graph.nodes.push(makeNode('value',0,0,'amount'));
  const wired=connectMaterialPorts(graph,{node:'amount',port:'value'},{node:'pbr',port:'roughness'});
  const key=materialLinkKey(wired.links.find(link=>link.from.node==='amount'));
  const muted=muteMaterialWires(wired,[key]);
  assert.equal(muted.links.find(link=>link.from.node==='amount').muted,true);
  const plan=compileMaterialGraph(muted);
  assert.equal(plan.nodes.some(n=>n.id==='amount'),false);
  assert.equal(plan.nodes.find(n=>n.id==='pbr').inputs.roughness,undefined);
  assert.deepEqual(muteMaterialWires(muted,[key]),wired);
  const copy=duplicateMaterialNodes(muted,['pbr']);
  assert.ok(copy.graph.links.some(l=>copy.selection.includes(l.to.node)&&l.from.node==='amount'&&l.muted));
  assert.throws(()=>muteMaterialWires(wired,[materialLinkKey(wired.links.find(l=>l.to.node==='output'))]),/输出/);
});

test('brush links use the same atomic replacement and preserve the required brush output',()=>{
  const graph=defaultBrushGraph();graph.nodes.push(makeNode('value',0,0,'value'));
  graph.nodes.at(-1).params.value=.3;
  const connected=connectMaterialPorts(graph,{node:'value',port:'value'},{node:'brush',port:'hardness'});
  const link=connected.links.find(l=>l.to.port==='hardness');
  const moved=editMaterialLinks(connected,[link],[{from:link.from,to:{node:'brush',port:'opacity'}}]);
  assert.equal(evaluateBrushGraph(moved).opacity,.3);
  assert.equal(evaluateBrushGraph(moved).hardness,1);
  assert.throws(()=>editMaterialLinks(moved,moved.links.filter(l=>l.to.node==='output')),/输出/);
  assert.equal(connected.links.find(l=>l.to.port==='hardness').from.node,'value');
});

test('link moves and bulk source replacement are atomic, preserve branches and reject invalid output removal',()=>{
  const graph=defaultMaterialGraph();graph.nodes.push(makeNode('value',0,0,'one'),makeNode('value',0,0,'two'));
  let next=connectMaterialPorts(graph,{node:'one',port:'value'},{node:'pbr',port:'metallic'});
  next=connectMaterialPorts(next,{node:'one',port:'value'},{node:'pbr',port:'roughness'});
  const old=structuredClone(next),outgoing=next.links.filter(l=>l.from.node==='one');
  next=editMaterialLinks(next,outgoing,outgoing.map(l=>({from:{node:'two',port:'value'},to:l.to})));
  assert.deepEqual(next.links.filter(l=>l.from.node==='two').map(l=>l.to.port).sort(),['metallic','roughness']);
  assert.deepEqual(old.links.filter(l=>l.from.node==='one'),outgoing);
  const line=next.links.find(l=>l.to.port==='metallic');const moved=editMaterialLinks(next,[line],[{from:line.from,to:{node:'pbr',port:'height'}}]);
  assert.equal(moved.links.some(l=>l.to.port==='metallic'),false);assert.equal(moved.links.find(l=>l.to.port==='height').from.node,'two');
  assert.equal(moved.links.find(l=>l.to.port==='roughness').from.node,'two');
  assert.deepEqual(connectMaterialPorts(next,line.from,line.to),next,'same endpoint keeps stable order and does not become an edit');
  assert.throws(()=>editMaterialLinks(next,[line],Array(2).fill(next.links.find(l=>l.to.port==='roughness'))),/输入重复/);
  assert.throws(()=>editMaterialLinks(next,next.links,[]),/输出需要连接/);assert.deepEqual(next.links.filter(l=>l.to.node==='output'),graph.links.filter(l=>l.to.node==='output'));
});

test('reconnect replaces only one typed input atomically',()=>{
  const graph=defaultMaterialGraph();graph.nodes.push(makeNode('color',0,0,'color'));
  const next=connectMaterialPorts(graph,{node:'color',port:'color'},{node:'pbr',port:'color'});
  assert.equal(next.links.find(link=>link.to.node==='pbr'&&link.to.port==='color').from.node,'color');
  assert.equal(graph.links[0].from.node,'paint');
  assert.throws(()=>connectMaterialPorts(graph,{node:'color',port:'color'},{node:'pbr',port:'roughness'}));
  const removed=removeMaterialNodes(next,['color']);
  assert.equal(removed.nodes.some(node=>node.id==='color'),false);
  assert.equal(removed.links.some(link=>link.to.port==='color'),false);
  assert.deepEqual(removed.links,next.links.filter(link=>link.from.node!=='color'));
});

test('one batch previews link swaps, reverse links and whole fanout replacement with the same rules as drop',()=>{
  const socket=(node,port)=>({node,port}),graph=defaultMaterialGraph();
  graph.nodes.push(makeNode('value',0,0,'one'),makeNode('value',0,0,'two'),
    makeNode('math',0,0,'calc'),makeNode('math',0,0,'later'));
  const one=socket('one','value'),two=socket('two','value'),metallic=socket('pbr','metallic'),roughness=socket('pbr','roughness');
  const calc=socket('calc','value'),later=socket('later','value'),a=socket('calc','a'),b=socket('calc','b');
  const next=editMaterialLinks(graph,[],[{from:one,to:metallic},{from:one,to:a},
    {from:two,to:roughness},{from:calc,to:socket('later','a')}]);
  const before=structuredClone(next);
  const source=(g,to)=>g.links.find(link=>link.to.node===to.node&&link.to.port===to.port)?.from;
  const move=startMaterialLinkDrag(next,metallic,false,false);
  assert.deepEqual(move,{kind:'link',from:one,detached:[{from:one,to:metallic}]});
  assert.deepEqual(materialLinkTargets(next,move,[roughness,socket('pbr','color'),metallic],true),[true,false,true]);
  const swapped=dropMaterialLink(next,move,roughness,true);
  assert.deepEqual(source(swapped,roughness),one);
  assert.deepEqual(source(swapped,metallic),two);
  assert.deepEqual(dropMaterialLink(next,move,metallic,true),next);
  assert.equal(source(dropMaterialLink(next,move,null,false),metallic),undefined);

  const reverse=startMaterialLinkDrag(next,b,false,false);
  assert.deepEqual(reverse,{kind:'reverse-link',to:b,detached:[]});
  assert.deepEqual(materialLinkTargets(next,reverse,[one,two,calc,later],false),[true,true,false,false]);
  assert.throws(()=>dropMaterialLink(next,reverse,later,false),/循环/);
  assert.deepEqual(source(dropMaterialLink(next,reverse,two,false),b),two);

  const group=startMaterialLinkDrag(next,one,true,true);
  assert.deepEqual(group.tos,[metallic,a]);
  assert.deepEqual(materialLinkTargets(next,group,[one,two,calc,later],false),[true,true,false,false]);
  const rewired=dropMaterialLink(next,group,two,false);
  assert.deepEqual(source(rewired,metallic),two);
  assert.deepEqual(source(rewired,a),two);
  const required=startMaterialLinkDrag(next,socket('output','surface'),false,false);
  assert.throws(()=>dropMaterialLink(next,required,null,false),/输出需要连接/);
  assert.deepEqual(next,before);
});

test('duplicate remaps internal links, retains incoming dependencies and never hijacks consumers',()=>{
  const graph=defaultMaterialGraph();let serial=0;
  const {graph:next,selection}=duplicateMaterialNodes(graph,['paint','pbr'],{},()=>`copy-${++serial}`);
  assert.deepEqual(selection,['copy-1','copy-2']);
  assert.equal(next.links.filter(link=>link.to.node==='output').length,1);
  assert.equal(next.links.find(link=>link.to.node==='output').from.node,'pbr');
  assert.equal(next.links.filter(link=>link.from.node==='copy-1'&&link.to.node==='copy-2').length,8);
  const onlyPBR=duplicateMaterialNodes(graph,['pbr'],{},()=>`copy-${++serial}`);
  assert.equal(onlyPBR.graph.links.filter(link=>link.to.node===onlyPBR.selection[0]).length,8);
  assert.deepEqual(next.nodes.at(-1).params,graph.nodes[1].params);next.nodes.at(-1).params.roughness=.1;assert.equal(graph.nodes[1].params.roughness,.5);
});

test('clipboard contains just internal links and pasted assets must exist in the target project',()=>{
  const graph=defaultMaterialGraph(),image=makeNode('image',0,0,'image'),asset='a'.repeat(64);image.params.asset=asset;graph.nodes.push(image);
  const fragment=copyMaterialNodes(graph,['pbr','image','output']);assert.equal(fragment.nodes.length,2);assert.deepEqual(fragment.links,[]);
  const parsed=parseMaterialClipboard(materialClipboardPrefix+JSON.stringify(fragment));assert.deepEqual(parsed,fragment);
  assert.throws(()=>pasteMaterialNodes(defaultMaterialGraph(),parsed,{}),/素材/);
  let serial=0;const result=pasteMaterialNodes(defaultMaterialGraph(),parsed,{[asset]:{}},{x:100,y:200},()=>`p-${++serial}`);
  assert.equal(Math.min(...result.graph.nodes.slice(3).map(node=>node.x)),100);
  assert.equal(Math.min(...result.graph.nodes.slice(3).map(node=>node.y)),200);
  assert.throws(()=>parseMaterialClipboard('ordinary clipboard text'));
  assert.throws(()=>parseMaterialClipboard(materialClipboardPrefix+'{'),/格式无效/);
  assert.throws(()=>parseMaterialClipboard(materialClipboardPrefix+JSON.stringify({...fragment,nodes:[image,image]})),/格式无效/);
  assert.throws(()=>removeMaterialNodes(graph,['output']));
  assert.equal(removeMaterialNodes(graph,['image']).nodes.length,3);
});

test('new nodes find vacant snapped positions including variable-height nodes',()=>{
  const nodes=[{id:'one',x:0,y:0},{id:'two',x:260,y:0}];
  const position=vacantMaterialPosition(nodes,{x:20,y:20},{one:600,two:600});
  assert.equal(Math.abs(position.x%20),0);assert.equal(Math.abs(position.y%20),0);
  assert.ok(nodes.every(node=>position.x+248<=node.x||position.x>=node.x+248||position.y+264<=node.y||position.y>=node.y+624));
});

test('dragged branches keep their individual mute states on move, Alt swap and Ctrl source replacement',()=>{
  const port=(node,port)=>({node,port});
  const source=defaultMaterialGraph();
  source.nodes.push(makeNode('value',0,0,'a'),makeNode('value',0,0,'b'));
  const a=port('a','value'),b=port('b','value'),metal=port('pbr','metallic'),rough=port('pbr','roughness');
  const graph=editMaterialLinks(source,[],[{from:a,to:metal,muted:true},{from:a,to:rough}]);
  const move=startMaterialLinkDrag(graph,metal,false,false);
  const height=port('pbr','height');
  const branch=(g,socket)=>g.links.find(l=>l.to.node===socket.node&&l.to.port===socket.port);
  const moved=dropMaterialLink(graph,move,height,false);
  assert.deepEqual(branch(moved,height),{from:a,to:height,muted:true});
  const fan=startMaterialLinkDrag(graph,a,true,true);
  const replaced=dropMaterialLink(graph,fan,b,false);
  assert.deepEqual(branch(replaced,metal),{from:b,to:metal,muted:true});
  assert.deepEqual(branch(replaced,rough),{from:b,to:rough});
  const mixed=connectMaterialPorts(graph,b,rough);
  const other=startMaterialLinkDrag(mixed,rough,false,false);
  const swapped=dropMaterialLink(mixed,other,metal,true);
  assert.deepEqual(branch(swapped,rough),{from:a,to:rough,muted:true});
  assert.deepEqual(branch(swapped,metal),{from:b,to:metal});
  assert.deepEqual(dropMaterialLink(graph,move,metal,false),graph);
});

test('delete and reconnect resolves selected chains and preserves muted fanout',()=>{
  const graph=defaultMaterialGraph();
  graph.nodes.push(makeNode('math',40,80,'gain'),makeNode('reroute',200,80,'route'));
  const join=(g,node,port,to,input)=>connectMaterialPorts(g,{node,port},{node:to,port:input});
  let wired=join(graph,'paint','height','gain','a');
  wired=join(wired,'gain','value','route','input');
  wired=join(wired,'route','output','pbr','roughness');
  wired=join(wired,'route','output','pbr','metallic');
  const branch=wired.links.find(l=>l.to.port==='metallic');
  branch.muted=true;
  const selected=['route','gain'];
  const source=g=>g.links.find(l=>l.to.port==='roughness');
  const snapshot=structuredClone(wired);
  const next=removeMaterialNodes(wired,selected,{},true);
  assert.deepEqual(source(next).from,{node:'paint',port:'height'});
  assert.deepEqual(next.links.find(l=>l.to.port==='metallic'),{...branch,from:source(next).from});
  assert.equal(source(next).muted,undefined);
  assert.deepEqual(wired,snapshot);
  wired.links.find(l=>l.to.node==='gain').muted=true;
  assert.equal(source(removeMaterialNodes(wired,selected,{},true)).muted,true);
  assert.equal(source(removeMaterialNodes(wired,selected)),undefined);
  const complex=join(wired,'paint','ao','gain','b');
  assert.throws(()=>removeMaterialNodes(complex,selected,{},true),/多个.*重连/);
  const dangling={...wired,links:wired.links.filter(l=>l.to.node!=='gain')};
  assert.throws(()=>removeMaterialNodes(dangling,selected,{},true),/缺少.*重连/);
  assert.throws(()=>removeMaterialNodes(wired,['output'],{},true),/输出不能删除/);
});
