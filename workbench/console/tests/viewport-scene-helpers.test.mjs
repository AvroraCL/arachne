import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import {createViewportSceneHelpers,sceneElementFrameBounds} from '../public/viewport-scene-helpers.mjs';
import {projectLightRig} from '../public/path-trace-lighting.mjs';
import {renderLightingDefaults} from '../public/render-lighting.mjs';

test('light icons stay in pixels while area edges follow the rendered emitter and its pick target',()=>{
  const helpers=createViewportSceneHelpers(new T.Scene());
  const center=new T.Vector3(.1,.2,-.3);
  for(const radius of [.08,80]){
    const bounds=new T.Box3().setFromCenterAndSize(center,new T.Vector3(radius*2,0,0));
    const lighting={...renderLightingDefaults,preset:'custom',lights:[
      {id:'lamp',name:'Area',kind:'area',enabled:true,color:'#ffffff',intensity:4,
        position:[.16,-.21,.1],width:.18,height:.06}]};
    helpers.update({lighting,bounds});
    const [light]=projectLightRig(lighting,center,radius);
    const box=sceneElementFrameBounds({activeElement:{kind:'light',id:'lamp'},lighting},bounds);
    assert.ok(box.getCenter(new T.Vector3()).distanceTo(light.position)<1e-9);
    assert.ok(box.getSize(new T.Vector3()).x>=Math.hypot(light.width,light.height)-1e-9);
    const [group]=helpers.root.children;
    assert.ok(group.position.distanceTo(light.position)<1e-9);
    const icon=group.children.find(node=>node.userData.isBillboard);
    let edges;
    group.traverse(node=>{if(node.userData.pickSegments)edges=node;});
    const [[a,b],[,c]]=edges.userData.pickSegments;
    assert.ok(Math.abs(a.distanceTo(b)-light.width)<1e-9);
    assert.ok(Math.abs(b.distanceTo(c)-light.height)<1e-9);
    assert.ok(edges.getWorldQuaternion(new T.Quaternion()).angleTo(light.quaternion)<1e-6);
    for(const camera of [new T.PerspectiveCamera(42,1,.001,1000),new T.OrthographicCamera(-1,1,1,-1,.001,1000)]){
      for(const zoom of [.5,2]){
        camera.zoom=zoom;camera.updateProjectionMatrix();
        camera.position.copy(light.position).add(new T.Vector3(0,0,2*radius));
        camera.lookAt(light.position);helpers.prepareFrame(camera,640,640);
        const edge=icon.localToWorld(new T.Vector3(12,0,0)).project(camera);
        assert.ok(Math.abs(edge.x*320-12)<1e-6);
        assert.deepEqual(helpers.pickAtScreen(320,320,{left:0,top:0,width:640,height:640},camera),
          {kind:'light',id:'lamp'});
      }
    }
  }
  helpers.dispose();
});

test('framing targets the selected camera even when another camera is active',()=>{
  const renderCamera={eye:[5,1,7]},bookmarks=[{id:'b',camera:{eye:[1,3,4]}}];
  const frame=id=>sceneElementFrameBounds({activeElement:{kind:'camera',id},renderCamera,bookmarks});
  assert.deepEqual(frame('b').getCenter(new T.Vector3()).toArray(),bookmarks[0].camera.eye);
  assert.deepEqual(frame('main').getCenter(new T.Vector3()).toArray(),renderCamera.eye);
  assert.equal(frame('missing'),null);
});

test('coincident camera helpers prefer explicit selection then the actual active shot',()=>{
  const helpers=createViewportSceneHelpers(new T.Scene());
  const renderCamera={eye:[0,0,2],target:[0,0,0],up:[0,1,0],projection:'perspective',fov:38,orthoHeight:2};
  const bookmarks=['studio','night'].map(id=>({id,camera:renderCamera}));
  const view=new T.PerspectiveCamera(42,1,.01,100);
  view.position.set(0,0,5);view.lookAt(0,0,0);
  const pick=()=>helpers.pickAtScreen(320,320,{left:0,top:0,width:640,height:640},view);
  for(const activeBookmarkId of ['studio','night',null]){
    helpers.update({renderCamera,bookmarks,activeBookmarkId});
    const active=helpers.root.children.filter(group=>group.children.some(child=>child.type==='Mesh'));
    assert.deepEqual(active.map(group=>group.userData.sceneHelperTarget.id),[activeBookmarkId??'main']);
    assert.deepEqual(pick(),{kind:'camera',id:activeBookmarkId??'main'});
  }
  helpers.update({renderCamera,bookmarks,activeBookmarkId:'night',activeElement:{kind:'camera',id:'studio'}});
  assert.deepEqual(pick(),{kind:'camera',id:'studio'});
  helpers.setVisible(false);
  helpers.setSuppressed(true);helpers.setSuppressed(false);
  assert.equal(helpers.root.visible,false,'a capture must not unhide locally isolated helpers');
  assert.equal(pick(),null);
  helpers.setVisible(true);
  assert.deepEqual(pick(),{kind:'camera',id:'studio'});
  helpers.dispose();
});
