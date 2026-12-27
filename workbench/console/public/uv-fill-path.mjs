// Selection and inspection paths use a nonzero fill rule. Normalize winding
// so mirrored islands reinforce each other without filling missing triangles.
export function appendUVTriangle(path,p,q,r){
  const flip=(q[0]-p[0])*(r[1]-p[1])<(r[0]-p[0])*(q[1]-p[1]);
  path.moveTo(...p);path.lineTo(...(flip?r:q));path.lineTo(...(flip?q:r));path.closePath();
}
