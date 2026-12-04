import fs from 'node:fs/promises';
import {evaluateMesh,meshHistory} from './hard-surface.mjs';
import {triangles} from './mesh-glb.mjs';

try{
  const [input,config,output,baked]=process.argv.slice(2),bytes=await fs.readFile(input),request=JSON.parse(await fs.readFile(config,'utf8'));
  if(request.history)console.log(JSON.stringify(meshHistory(bytes)));
  else{
    const result=await evaluateMesh(bytes,request,baked?await fs.readFile(baked):null);
    if(request.preview){
      let corners=0;
      const parts=result.visibleParts.map(({node,primitive,mesh,materialName})=>{
        const positions=[],affected=[];
        for(const face of mesh.faces.values())for(const t of triangles(face)){
          if((corners+=3)>500000)throw Error('结果过大，无法生成交互预览');
          if(mesh.affected?.has(face))affected.push(positions.length/9);
          for(const i of t)positions.push(...face[i].p.toArray());
        }
        return {node,primitive,positions,affected,materialName};
      });
      console.log(JSON.stringify({parts,faceCount:result.faceCount}));
    }else{await fs.writeFile(output,result.bytes);console.log(JSON.stringify({selection:result.selection}));}
  }
}catch(error){console.error(error.message);process.exitCode=1;}
