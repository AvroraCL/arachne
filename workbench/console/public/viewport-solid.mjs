import * as THREE from 'three';

// View-space studio lighting. The neutral model must remain readable under
// any combination of scene emitters, HDRI, exposure and display transform.
export const solidStudioGLSL=`
  float studioDiffuse(vec3 n, vec3 light, float wrap) {
    float t = (dot(n, normalize(light)) + wrap) / (1.0 + wrap);
    return clamp(t, 0.0, 1.0);
  }
  vec3 solidStudio(vec3 n, vec3 eye) {
    vec3 key = normalize(vec3(-0.62, 0.72, 0.46));
    float gray = 0.027
      + 0.345 * studioDiffuse(n, key, 0.20)
      + 0.098 * studioDiffuse(n, vec3(0.76, 0.32, -0.58), 0.32)
      + 0.043 * studioDiffuse(n, vec3(0.14, -0.96, 0.25), 0.63);
    float gloss = max(dot(n, normalize(key + eye)), 0.0);
    float highlight = 0.105 * pow(gloss, 28.0) * max(dot(n, key), 0.0);
    return vec3(gray + highlight) * (0.83 + 0.17 * smoothstep(0.0, 0.35, dot(n, eye)));
  }
`;

export function createSolidMaterial(flatShading=false){
  // Use Three's matcap vertex and normal path for skinning, morphs, instancing,
  // missing normals (flat shading) and the viewport's X-ray opacity.
  const material=new THREE.MeshMatcapMaterial({flatShading,toneMapped:false});
  material.onBeforeCompile=shader=>{
    shader.fragmentShader=solidStudioGLSL+shader.fragmentShader.replace('#include <opaque_fragment>',`
      vec3 eye = isOrthographic ? vec3(0.0, 0.0, 1.0) : viewDir;
      outgoingLight = solidStudio(normal, eye);
      #include <opaque_fragment>
    `);
  };
  return material;
}

// Workbench-style visible object boundaries. Compare IDs, not brightness:
// adjacent coplanar parts remain distinct without tracing every triangle.
export function createSolidOutline(){
  const size=new THREE.Vector2(),clear=new THREE.Color();
  const ids=new THREE.WebGLRenderTarget(1,1,{
    minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter
  });
  const id=new THREE.Color();
  const mask=new THREE.ShaderMaterial({
    uniforms:{part:{value:id}},toneMapped:false,
    vertexShader:THREE.ShaderLib.basic.vertexShader,
    fragmentShader:'uniform vec3 part; void main(){gl_FragColor=vec4(part,1.0);}'
  });
  mask.onBeforeRender=(_renderer,_scene,_camera,_geometry,object)=>{
    id.setHex(object.id,THREE.LinearSRGBColorSpace);
    mask.uniformsNeedUpdate=true;
  };
  const parts=new THREE.Scene();
  parts.matrixWorldAutoUpdate=false;
  parts.overrideMaterial=mask;
  const quad=new THREE.Mesh(new THREE.PlaneGeometry(2,2),new THREE.ShaderMaterial({
    uniforms:{ids:{value:ids.texture}},transparent:true,depthTest:false,depthWrite:false,toneMapped:false,
    vertexShader:'void main(){gl_Position=vec4(position.xy,0.0,1.0);}',
    fragmentShader:`
      uniform sampler2D ids;
      float boundary(ivec2 p,vec4 center){
        ivec2 hi=textureSize(ids,0)-1;
        vec4 neighbor=texelFetch(ids,clamp(p,ivec2(0),hi),0);
        return any(notEqual(center,neighbor)) ? 1.0 : 0.0;
      }
      void main(){
        ivec2 p=ivec2(gl_FragCoord.xy);
        vec4 center=texelFetch(ids,p,0);
        float count=boundary(p+ivec2(1,0),center)+boundary(p-ivec2(1,0),center)
                   +boundary(p+ivec2(0,1),center)+boundary(p-ivec2(0,1),center);
        gl_FragColor=vec4(0.0,0.0,0.0,min(0.36,0.22*count)*center.a);
      }`
  }));
  quad.frustumCulled=false;
  return {
    render(renderer,root,camera){
      if(renderer.getRenderTarget())return;
      renderer.getDrawingBufferSize(size);
      ids.setSize(size.x,size.y);
      const auto=renderer.autoClear,alpha=renderer.getClearAlpha();
      renderer.getClearColor(clear);
      // Reuse the matrices from the solid draw without reparenting the model
      // or including the grid, light icons and camera guides in the mask.
      parts.children.push(root);
      try{
        renderer.autoClear=false;
        renderer.setRenderTarget(ids);
        renderer.setClearColor(0,0);
        renderer.clear();
        renderer.render(parts,camera);
        renderer.setRenderTarget(null);
        renderer.render(quad,camera);
      }finally{
        parts.children.length=0;
        renderer.setRenderTarget(null);
        renderer.setClearColor(clear,alpha);
        renderer.autoClear=auto;
      }
    },
    dispose(){ids.dispose();mask.dispose();quad.geometry.dispose();quad.material.dispose();}
  };
}
