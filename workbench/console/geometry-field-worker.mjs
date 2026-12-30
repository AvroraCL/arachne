import {parentPort} from 'node:worker_threads';
import {geometryFields} from './public/uv-selection-geometry.mjs';

parentPort.on('message',({field,rows})=>{
  try{
    const result=geometryFields(field,rows);
    parentPort.postMessage({result},[result.buffer]);
  }catch(error){
    parentPort.postMessage({error:error.message});
  }
});
