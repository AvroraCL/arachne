import fs from 'node:fs/promises';
import {evaluateMesh,meshHistory} from './hard-surface.mjs';
import {previewGeometry} from './mesh-preview.mjs';

try{
  const [input,config,output,baked]=process.argv.slice(2),bytes=await fs.readFile(input),request=JSON.parse(await fs.readFile(config,'utf8'));
  if(request.history)console.log(JSON.stringify(meshHistory(bytes)));
  else{
    const result=await evaluateMesh(bytes,request,baked?await fs.readFile(baked):null);
    if(request.preview){
      const parts=result.visibleParts.map(({node,primitive,mesh,materialName,replaceNode})=>({
        node,primitive,materialName,replaceNode,...previewGeometry(mesh,request.previewEncoding==='indexed32')
      }));
      await fs.writeFile(output,JSON.stringify({parts,faceCount:result.faceCount,mergedCount:result.mergedCount}));
    }else{await fs.writeFile(output,result.bytes);console.log(JSON.stringify({selection:result.selection}));}
  }
}catch(error){console.error(error.message);process.exitCode=1;}
