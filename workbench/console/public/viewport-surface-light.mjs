import * as THREE from 'three';

// A static-mesh reference adapter. Borrow geometry and maps from the same
// renderer. Never parent, mutate or dispose the editor's objects.
export function create(){
  const scene=new THREE.Scene(),sun=new THREE.DirectionalLight();
  scene.background=new THREE.Color(0x383838);
  scene.add(sun,new THREE.HemisphereLight(0xffffff,0x808080,.65));
  const meshes=new Map(),materials=new Map();
  let frame=0;

  function surface(source,read){
    let entry=materials.get(source);
    if(!entry){
      entry={material:new THREE.MeshStandardMaterial()};
      materials.set(source,entry);
    }
    if(entry.frame===frame)return entry.material;
    entry.frame=frame;
    const m=entry.material;
    const {color,normal,roughness,metallic}=read(source);
    // The sample inspects painted relief. Missing or original normals use
    // the geometric normal. Normal textures are linear, tangent-space +Y.
    const maps={map:color.texture,normalMap:normal.origin==='edited'?normal.texture:null,
      roughnessMap:roughness.texture,metalnessMap:metallic.texture,alphaMap:source.alphaMap??null};
    for(const [key,value] of Object.entries(maps)){
      if(m[key]!==value){m[key]=value;m.needsUpdate=true;}
    }
    for(const key of ['side','transparent','alphaTest','vertexColors','flatShading']){
      if(source[key]!==undefined&&m[key]!==source[key]){m[key]=source[key];m.needsUpdate=true;}
    }
    m.color.copy(source.color);
    m.normalScale.set(1,normal.y);
    m.roughness=source.roughness??1;
    m.metalness=metallic.origin==='missing'&&source.metalnessMap?0:source.metalness??0;
    m.opacity=source.opacity;
    m.depthWrite=source.depthWrite;
    m.visible=source.visible;
    return m;
  }
  function draw({root,camera,renderer,parameters,readMaterial,visible}){
    frame++;
    const az=parameters.angle*Math.PI/180;
    sun.position.set(Math.cos(az),.7,Math.sin(az));
    sun.intensity=parameters.power*Math.PI;
    root.updateWorldMatrix(true,true);
    root.traverseVisible(object=>{
      if(!object.isMesh||object.userData.meshPaintPreview||!visible(object))return;
      if(object.isSkinnedMesh||object.isInstancedMesh||object.isBatchedMesh||object.morphTargetInfluences?.length)
        throw Error('材质测光示例仅支持静态网格');
      let proxy=meshes.get(object);
      if(!proxy){
        proxy=new THREE.Mesh(object.geometry,object.material);
        proxy.matrixAutoUpdate=false;
        meshes.set(object,proxy);scene.add(proxy);
      }
      proxy.userData.frame=frame;
      proxy.geometry=object.geometry;
      proxy.matrix.copy(object.matrixWorld);proxy.matrixWorldNeedsUpdate=true;
      proxy.layers.mask=object.layers.mask;
      const source=object.material;
      proxy.material=Array.isArray(source)?source.map(m=>surface(m,readMaterial)):surface(source,readMaterial);
    });
    for(const [object,proxy] of meshes)if(proxy.userData.frame!==frame){
      scene.remove(proxy);meshes.delete(object);
    }
    for(const [source,entry] of materials)if(entry.frame!==frame){
      entry.material.dispose();materials.delete(source);
    }
    renderer.render(scene,camera);
  }
  function dispose(){
    for(const {material} of materials.values())material.dispose();
    materials.clear();meshes.clear();scene.clear();
  }
  return {draw,dispose};
}
