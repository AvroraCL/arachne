import test from 'node:test';
import assert from 'node:assert/strict';
import {recordFlow} from '../public/ui-controls.mjs';
import {validateFlow} from '../public/ui-flow.mjs';

function fixture(t){
  const previous=globalThis.document;
  const field=(type,selector)=>({type,matches:q=>q===selector,contains:()=>false,
    closest:()=>null,checkValidity:()=>true});
  const fill=field('button','button'),search=field('search','input,select');
  const elements={fill,'asset-search':search};
  const root=globalThis.document=Object.assign(new EventTarget(),{
    getElementById:key=>elements[key],querySelectorAll:()=>[]
  });
  const layers=new Set(['original']);
  const session=recordFlow({snapshot:()=>({workspace:'material'}),view:()=>null,layerIds:()=>new Set(layers)});
  t.after(()=>{session.discard();globalThis.document=previous;});
  function dispatch(type,target){
    const event=new Event(type);
    Object.defineProperty(event,'target',{value:target});
    root.dispatchEvent(event);
  }
  return {session,layers,create:()=>dispatch('click',fill),
    input:value=>{search.value=value;dispatch('input',search);}};
}

test('a rejected creation never binds a layer fetched by conflict recovery',t=>{
  const {session,layers,create}=fixture(t);
  create();
  session.commandFailed();
  layers.add('external');
  create();
  layers.add('mine');
  const {script,warnings}=session.stop();
  assert.deepEqual(validateFlow(script).steps,[
    {op:'click',target:'workspace.material'},
    {op:'click',target:'material.fill',bind:'mine',writes:1}
  ]);
  assert.equal(warnings.length,1);
});

test('a create click with no resulting layer is omitted, not replayed as a new edit',t=>{
  const {session,create}=fixture(t);
  create();
  const {script,warnings}=session.stop();
  assert.equal(script.steps.length,1);
  assert.equal(warnings.length,1);
});

test('an oversized search cannot leave an invalid recording or replay an earlier prefix',t=>{
  const {session,input}=fixture(t);
  input('valid');
  input('a'.repeat(4097));
  const {script,warnings}=session.stop();
  assert.equal(validateFlow(script).steps.length,1);
  assert.equal(warnings.length,1);
});

test('a corrected search at the limit stays replayable',t=>{
  const {session,input}=fixture(t);
  input('a'.repeat(4097));
  input('b'.repeat(4096));
  const {script}=session.stop();
  assert.equal(validateFlow(script).steps.at(-1).value,'b'.repeat(4096));
});

test('focus changes while awaiting a create response preserve the pending binding',t=>{
  const {session,create,input,layers}=fixture(t);
  create();
  input('next');
  layers.add('delayed');
  const {script,warnings}=session.stop();
  assert.deepEqual(script.steps[1],{op:'click',target:'material.fill',bind:'delayed',writes:1});
  assert.equal(script.steps[2].value,'next');
  assert.deepEqual(warnings,[]);
});

test('a later failure cannot discard a previously confirmed creation',t=>{
  const {session,create,layers}=fixture(t);
  create();
  layers.add('committed');
  session.commandFailed();
  const {script,warnings}=session.stop();
  assert.equal(script.steps[1].bind,'committed');
  assert.deepEqual(warnings,[]);
});
