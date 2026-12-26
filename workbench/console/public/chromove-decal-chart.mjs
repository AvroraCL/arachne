// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
import {Matrix3,Vector3} from 'three';

// Project along the decal normal onto the local triangle. Its UV chart may
// be mirrored, rotated or stretched. Keep the source mesh unchanged.
export function decalChart(points,uv,projector){
  const [a,b,c]=points.map(p=>new Vector3(...p));
  const ab=b.sub(a),ac=c.sub(a);
  const n=new Vector3(...projector.normal).normalize(),center=new Vector3(...projector.center);
  const basis=new Matrix3().set(ab.x,ac.x,n.x,ab.y,ac.y,n.y,ab.z,ac.z,n.z);
  const [[u,v],[ub,vb],[uc,vc]]=uv;
  const x=ub-u,y=vb-v,r=uc-u,s=vc-v;
  const det=x*s-y*r;
  if(Math.abs(basis.determinant())<1e-14||Math.abs(det)<1e-14)return null;
  basis.invert();
  return {
    uv(point){
      const p=new Vector3(...point).sub(a).applyMatrix3(basis);
      return [u+x*p.x+r*p.y,v+y*p.x+s*p.y];
    },
    point(U,V){
      const i=((U-u)*s-(V-v)*r)/det,j=((V-v)*x-(U-u)*y)/det;
      const p=a.clone().addScaledVector(ab,i).addScaledVector(ac,j);
      return p.addScaledVector(n,n.dot(center)-n.dot(p)).toArray();
    }
  };
}

export function projectorCutoff(projector){
  return projector.maxAngle==null ? .15 : Math.cos(projector.maxAngle*Math.PI/180);
}

// Keep the view orientation unless the hit face itself would be rejected.
// Never turn a back-facing hit into a projection from behind the model.
export function orientProjector(hit,projector){
  if(!hit.normal)return projector;
  const facing=new Vector3(...hit.normal).normalize().dot(new Vector3(...projector.normal).normalize());
  return facing>0&&facing<=projectorCutoff(projector)+1e-6 ? surfaceProjector(hit,projector) : projector;
}

export function surfaceProjector(hit,projector){
  const normal=new Vector3(...hit.normal).normalize();
  const up=new Vector3(...projector.up).projectOnPlane(normal);
  if(up.lengthSq()<1e-8)up.set(0,0,1).projectOnPlane(normal);
  if(up.lengthSq()<1e-8)up.set(0,1,0).projectOnPlane(normal);
  return {...projector,normal:normal.toArray(),up:up.normalize().toArray()};
}
