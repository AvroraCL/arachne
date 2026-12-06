import {writer} from '../mesh-glb.mjs';

// Adjacent quads with separate UV islands and a four-column red/blue texture.
export function seamModel(gap=.0005,{folded=false,normals=folded}={}){
  const doc={asset:{version:'2.0'},scenes:[{nodes:[0]}],scene:0,nodes:[{mesh:0,name:'双面接缝'}],
    meshes:[{primitives:[]}],buffers:[{byteLength:0}],accessors:[],bufferViews:[],
    materials:[{name:'接缝色标',doubleSided:true,pbrMetallicRoughness:{baseColorTexture:{index:0},metallicFactor:0,roughnessFactor:1}}],
    textures:[{source:0}],images:[]};
  const out=writer(doc,Buffer.alloc(0));
  const positions=[-1,0,1,0,0,1,0,0,-1,-1,0,-1, gap,0,1,1,0,1,1,0,-1,gap,0,-1];
  if(folded){
    const angle=Math.PI/5;
    for(const i of [5,6]){
      positions[3*i]=gap+Math.cos(angle)*(1-gap);
      positions[3*i+1]=Math.sin(angle)*(1-gap);
    }
    Object.assign(doc.materials[0].pbrMetallicRoughness,{metallicFactor:.38,roughnessFactor:.23});
  }
  const uv=[0,0,.4,0,.4,1,0,1, .6,0,1,0,1,1,.6,1];
  doc.meshes[0].primitives.push({attributes:{POSITION:out.attribute(positions,'VEC3',5126),TEXCOORD_0:out.attribute(uv,'VEC2',5126)},
    indices:out.attribute([0,1,2,0,2,3,4,5,6,4,6,7],'SCALAR',5125),material:0,extras:{arachneFaceGroups:[0,0,2,2]}});
  if(normals){
    const directions=Array.from({length:8},(_,i)=>{
      const angle=(i<4?-6:42)*Math.PI/180;
      return [-Math.sin(angle),Math.cos(angle),0];
    });
    doc.meshes[0].primitives[0].attributes.NORMAL=out.attribute(directions.flat(),'VEC3',5126);
  }
  doc.images.push({mimeType:'image/png',bufferView:out.append(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAI0lEQVR4nGP4YCR3IkpDZMEzjahVDM9SAlYZidjsOyEZ/xAAjCQK9gk4Kk4AAAAASUVORK5CYII=','base64'))});
  return out.finish();
}
