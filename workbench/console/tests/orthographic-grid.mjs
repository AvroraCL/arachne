import assert from 'node:assert/strict';

export async function verifyOrthographicGrid(page){
  const errors=[];
  page.on('console',msg=>{if(msg.type()==='error'&&/shader|WebGLProgram/i.test(msg.text()))errors.push(msg.text());});
  const samples=await page.evaluate(async()=>{
    const THREE=await import('three');
    const {createInfiniteGrid,createWorldAxes}=await import('/viewport-ground.mjs');
    const renderer=new THREE.WebGLRenderer({antialias:false,preserveDrawingBuffer:true});
    const size=241,mid=120;
    renderer.setSize(size,size);document.body.append(renderer.domElement);
    renderer.setClearColor('#3f3f3f');
    const origin=new THREE.Vector3(),grid=createInfiniteGrid(()=>origin),axes=createWorldAxes(()=>origin);
    const scene=new THREE.Scene();scene.add(grid,axes);
    const camera=new THREE.OrthographicCamera(-4,4,4,-4,.1,40);
    const gl=renderer.getContext(),pixels=new Uint8Array(size*size*4);
    function pixel(x,y){const i=4*(y*size+x);return Array.from(pixels.subarray(i,i+3));}
    function draw(eye,up=[0,1,0]){
      camera.position.fromArray(eye);camera.up.fromArray(up);camera.lookAt(origin);camera.updateProjectionMatrix();
      renderer.render(scene,camera);gl.readPixels(0,0,size,size,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      return [pixel(mid+60,mid),pixel(mid,mid+60)];
    }
    const face=[draw([0,0,10]),draw([0,0,-10]),draw([10,0,0]),draw([-10,0,0]),draw([0,10,0],[0,0,-1]),draw([0,-10,0],[0,0,1])];
    const contrast=()=>{const row=Array.from({length:80},(_,i)=>pixel(7+i,17)[0]);return Math.max(...row)-Math.min(...row);};
    draw([0,0,10]);const normal=contrast();
    camera.zoom=100;draw([0,0,10]);const close=contrast();
    camera.zoom=.01;draw([0,0,10]);const far=contrast();
    origin.x=2;camera.zoom=1;draw([2,0,10]);
    const panned=[pixel(mid-60,mid+32),pixel(mid,mid+32)];origin.x=0;
    camera.zoom=1;draw([10,1.3,0]);const grazing=[pixel(mid,mid+6),pixel(mid,mid+118)];
    const box=new THREE.Mesh(new THREE.BoxGeometry(2,2,.5),new THREE.MeshBasicMaterial({color:'#ffffff'}));
    box.position.z=-1;scene.add(box);draw([0,0,10]);const occluded=pixel(mid,mid);
    box.geometry.dispose();box.material.dispose();
    for(const mesh of [grid,axes]){mesh.geometry.dispose();mesh.material.dispose();}
    renderer.dispose();renderer.domElement.remove();
    return {face,normal,close,far,panned,grazing,occluded};
  });
  assert.deepEqual(errors,[]);
  const dominant=rgb=>rgb.indexOf(Math.max(...rgb));
  for(const [i,colors] of samples.face.entries()){
    assert.deepEqual(colors.map(dominant),[[0,2],[0,2],[1,2],[1,2],[0,1],[0,1]][i]);
    for(const rgb of colors)assert.ok(Math.max(...rgb)-Math.min(...rgb)>40,JSON.stringify(rgb));
  }
  for(const contrast of [samples.normal,samples.close,samples.far])assert.ok(contrast>5,JSON.stringify(samples));
  assert.equal(dominant(samples.panned[0]),2);
  assert.ok(samples.panned[0][2]-samples.panned[0][0]>40);
  assert.ok(Math.max(...samples.panned[1])-Math.min(...samples.panned[1])<3);
  const [near,edge]=samples.grazing;
  assert.ok(near[0]-near[1]>edge[0]-edge[1]+10,JSON.stringify(samples.grazing));
  assert.deepEqual(samples.occluded,[255,255,255]);
  console.log('PASS 正交网格像素检查：六个轴向、四个数量级的缩放、斜视淡出、模型遮挡');
}
