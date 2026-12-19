import test from 'node:test';
import assert from 'node:assert/strict';
import {planPath} from '../public/material-path.mjs';

test('path spacing follows distance through corners and skips duplicate inputs',()=>{
  const cfg={angle:90,spacing:100};
  const s=planPath([[0,0],[0,0],[5,0],[5,7]],4,cfg);
  assert.deepEqual(s.map(a=>a.slice(0,2)),[[0,0],[4,0],[5,3],[5,7]]);
  assert.equal(s[2][2],Math.PI);
  assert.equal(planPath([[1,2]],4,cfg).length,1);
  assert.throws(()=>planPath([[0,0],[20000,0]],1,cfg));
});

test('node evaluation is repeatable, seed dependent and independent of event density',()=>{
  const targets=['size','angle','tint','height','roughness'];
  const cfg={seed:42,angle:0,spacing:100,nodes:targets.map(target=>({target,source:'random',gain:1,period:4}))};
  const a=planPath([[0,0],[16,0]],4,cfg);
  assert.deepEqual(a,planPath([[0,0],[1,0],[5,0],[16,0]],4,cfg));
  assert.notDeepEqual(a,planPath([[0,0],[16,0]],4,{...cfg,seed:43}));
  for(let k=2;k<7;k++)assert.ok(new Set(a.map(v=>v[k])).size>1);
  const b=planPath([[0,0],[16,0]],4,{...cfg,nodes:[{target:'tint',source:'alternating',gain:1,period:2}]});
  assert.deepEqual(b.map(d=>d[4]),[0,1,0,1,0]);
  assert.throws(()=>planPath([[0,0]],1,{...cfg,nodes:Array(17).fill(cfg.nodes[0])}));
});

import {coatLayers} from '../public/uv-selection-geometry.mjs';

test('coating produces linked, channel-specific masks with signed relief',()=>{
  const first={source:'s',channel:'mask',width:3,depth:22,rim:-40,shadow:30};
  const [publish,shadow,rim,base]=coatLayers(first);
  assert.equal(publish.patch.anchorPoint,true);
  assert.equal(shadow.patch.values.ao,.7);
  assert.equal(rim.patch.values.height,.3);
  assert.equal(base.patch.values.height,.61);
  assert.equal(rim.patch.maskEffects[0].source,'s');
  assert.equal(coatLayers({...first,rim:0,shadow:0}).length,2);
  assert.throws(()=>coatLayers({...first,width:0}));
});

import {parameterTargets,parameterOperations} from '../public/material-parameters.mjs';

test('portable parameters update nested targets together and preserve unrelated controls',()=>{
  const group={id:'g',kind:'group'};
  const base={kind:'fill',opacity:1,parentId:'g',channels:{color:true},values:{color:'#ff00ff',roughness:.5},
    maskEffects:[{kind:'rust',threshold:.25}],materialControls:{color:'漆色',rust:'锈蚀范围'}};
  const layers=[group,{...base,id:'a'},{id:'sub',kind:'group',parentId:'g'},
    {...base,id:'b',parentId:'sub'},{...base,id:'unrelated',parentId:null}];
  const targets=parameterTargets(layers,group);
  const ops=parameterOperations(targets,new Map(),new Map([['漆色','#00ff00'],['锈蚀范围',.75]]));
  assert.deepEqual(ops.map(o=>o.id),['a','b']);
  assert.deepEqual(ops[0].patch.values,{color:'#00ff00',roughness:.5});
  assert.equal(ops[1].patch.maskEffects[0].threshold,.25);
  assert.equal(base.values.color,'#ff00ff');
  assert.deepEqual(parameterOperations(targets,new Map(),new Map()),[]);
});

test('particles are seeded, follow screen gravity and preserve node values',()=>{
  for(const shape of ['rain','mud','flow']){
    const cfg={shape,spacing:100,angle:0,seed:9,spread:100,gravity:100};
    const run=opts=>planPath([[0,0]],30,{...cfg,...opts});
    const a=run({});
    assert.deepEqual(a,run({}));
    assert.notDeepEqual(a,run({seed:8}));
    assert.ok(a.length>5);
    assert.ok(a.every(p=>p[3]>0&&p[5]===.45));
    assert.ok(run({angle:90}).every(([x,y],i)=>Math.hypot(x+a[i][1],y-a[i][0])<1e-8));
    if(shape!=='mud')assert.ok(a.at(-1)[1]>0 && run({gravity:0}).at(-1)[1]===0);
    assert.throws(()=>run({spread:-1}));
  }
});
