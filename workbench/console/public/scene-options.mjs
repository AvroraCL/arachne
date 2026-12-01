import {normalizeDesktopPreferences} from './uv-selection-geometry.mjs';

export const sceneOptions=(raw={})=>normalizeDesktopPreferences('display',raw);
export const SCENE_DEFAULTS=Object.freeze(sceneOptions());

// Compare poses at a scale-relative subpixel tolerance; send the original pose to Cycles.
export function previewCameraKey(camera,radius=1){
 const base=Number.isFinite(radius)&&radius>0?radius:1;const scale=Math.max(1e-12,Math.min(base,camera.orthoHeight||base));
 const quantum=10**(Math.floor(Math.log10(scale))-7);
 const snap=n=>Math.round(n/quantum);
 return {projection:camera.projection,quantum,eye:camera.eye.map(snap),target:camera.target.map(snap),up:camera.up.map(n=>Math.round(n*1e7)),fov:Math.round(camera.fov*1e6),orthoHeight:snap(camera.orthoHeight)};
}

export function previewKeysEqual(a,b){
 if(a===b)return true;if(!a||!b)return false;
 try{const x=JSON.parse(a),y=JSON.parse(b);if(x.context!==y.context||JSON.stringify(x.size)!==JSON.stringify(y.size)||JSON.stringify(x.scene)!==JSON.stringify(y.scene))return false;
 const c=x.camera,d=y.camera;if(c.projection!==d.projection)return false;
 const q=Math.max(c.quantum,d.quantum)*2;
 const close=(u,v,e)=>Math.abs(u-v)<=e+Number.EPSILON*Math.max(Math.abs(u),Math.abs(v))*8;
 for(const k of ['eye','target'])for(let i=0;i<3;i++)if(!close(c[k][i]*c.quantum,d[k][i]*d.quantum,q))return false;
 for(let i=0;i<3;i++)if(Math.abs(c.up[i]-d.up[i])>2)return false;
 return Math.abs(c.fov-d.fov)<=2&&close(c.orthoHeight*c.quantum,d.orthoHeight*d.quantum,q);
 }catch{return false;}
}
