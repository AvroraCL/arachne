import {sampleWarpGeometry,validateWarpGeometry,warpCssTransform} from './uv-selection-geometry.mjs';

export const warpModes=[
  ['skew','斜切'],['distort','四角扭曲'],['perspective','透视'],['mesh','网格变形'],['smooth','平滑网格变形']
];
export const quadPoints=[[0,0],[1,0],[1,1],[0,1]];
export const meshPoints=Array.from({length:9},(_,i)=>[(i%3)/2,Math.floor(i/3)/2]);
export const meshTriangles=[
  [0,1,4],[0,4,3],[1,2,5],[1,5,4],[3,4,7],[3,7,6],[4,5,8],[4,8,7]
];
export const warpBase=mode=>mode==='mesh'?meshPoints:quadPoints;
export const smoothMeshSteps=[2,3,4,5];
export const isMeshWarp=warp=>warp?.mode==='mesh'||warp?.mode==='smooth';

export function smoothMesh(u,v,source){
  return {mode:'smooth',u,v,points:warpPoints(source,v.flatMap(y=>u.map(x=>[x,y])))};
}
export function createSmoothMesh(cells,source){
  const knots=Array.from({length:cells+1},(_,i)=>i/cells);
  return smoothMesh(knots,knots,source);
}
export function validImageWarp(warp){
  if(!warp||!warpModes.some(([mode])=>warp.mode===mode)||
     !Array.isArray(warp.points)||
     warp.points.some(point=>!Array.isArray(point)||point.length!==2||
       point.some(value=>typeof value!=='number')))return false;
  if(warp.mode==='smooth'){
    const knots=values=>Array.isArray(values)&&values.length>=2&&values.every(value=>typeof value==='number');
    if(Object.keys(warp).length!==4||!knots(warp.u)||!knots(warp.v)||
       warp.points.length!==warp.u.length*warp.v.length)return false;
  }else if(Object.keys(warp).length!==2||warp.points.length!==warpBase(warp.mode).length)return false;
  return validateWarpGeometry(warp);
}

export function imagePlacement(layer,assets){
  const dimensions=layer.kind==='shape'?layer.shape:layer.embedded??assets[layer.asset];
  if(!dimensions)return null;
  const ratio=layer.scale/Math.max(dimensions.width,dimensions.height);
  const width=dimensions.width*ratio*layer.stretch[0],height=dimensions.height*ratio*layer.stretch[1];
  const angle=layer.rotation*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
  return {
    matrix:[width*c,width*s,-height*s,height*c,layer.x-(width*c-height*s)/2,layer.y-(width*s+height*c)/2],
    toCanvas([u,v]){
      const x=(u-.5)*width,y=(v-.5)*height;
      return [layer.x+x*c-y*s,layer.y+x*s+y*c];
    },
    toLayer([x,y]){
      const dx=x-layer.x,dy=y-layer.y;
      return [.5+(dx*c+dy*s)/width,.5+(-dx*s+dy*c)/height];
    }
  };
}

const inUnitSquare=point=>point?.every(n=>n>=-1e-9&&n<=1+1e-9);

export function warpPoints(warp,points,inverse=false,allowOutside=false){
  return warp?sampleWarpGeometry(warp,points,inverse,allowOutside):points;
}

export function warpPoint(warp,point,inverse=false,allowOutside=false){
  return warpPoints(warp,[point],inverse,allowOutside)[0];
}

export function imageQuadTransform(project,width,height){
  return warpCssTransform(quadPoints.map(project),width,height);
}

export const identityImageSpace=Object.freeze([1,0,0,1,0,0]);
function toSpace([u,v],[a,b,d,e,x,y]){
  const det=a*e-b*d;
  return [(e*(u-x)-d*(v-y))/det,(-b*(u-x)+a*(v-y))/det];
}
function fromSpace([u,v],[a,b,d,e,x,y]){
  return [a*u+d*v+x,b*u+e*v+y];
}

// A mask edit uses the canvas coordinates at the time it was made.
export function mapImageMaskPoint(layer,edit,point,inverse=false){
  const current=layer.maskTransform??identityImageSpace,authored=edit.maskSpace??identityImageSpace;
  const steps=layer.maskWarpSteps?.slice(edit.maskWarpIndex??0)??[];
  let local=toSpace(point,inverse?current:authored);
  for(const {space,placement,from,to} of inverse?steps.reverse():steps){
    const canvas=fromSpace(local,space);
    const uv=toSpace(canvas,placement);
    const source=warpPoint(inverse?to:from,uv,true);
    const mapped=inUnitSquare(source)&&warpPoint(inverse?from:to,source,false);
    if(mapped)local=toSpace(fromSpace(mapped,placement),space);
  }
  return fromSpace(local,inverse?authored:current);
}

export function warpMesh(points){
  return warpPoints({mode:'distort',points},meshPoints);
}

export function dragWarpPoint(base,index,point){
  const points=base.points.map(value=>[...value]);
  const [dx,dy]=point.map((value,axis)=>value-points[index][axis]);
  if(base.mode==='skew'){
    const axis=Math.abs(dx)>=Math.abs(dy)?0:1;
    const neighbor=axis===0?[1,0,3,2][index]:[3,2,1,0][index];
    points[index][axis]+=axis?dy:dx;
    points[neighbor][axis]+=axis?dy:dx;
  }else if(base.mode==='perspective'){
    const axis=Math.abs(dx)>=Math.abs(dy)?0:1;
    const neighbor=axis===0?[1,0,3,2][index]:[3,2,1,0][index];
    points[index][axis]+=axis?dy:dx;
    points[neighbor][axis]-=axis?dy:dx;
  }else points[index]=point;
  return {...base,points};
}
