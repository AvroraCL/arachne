// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
// Work in viewport CSS pixels, independent of the texture resolution.
export function alignMove(start,delta,targets,bypass=false){
  const guides=[null,null];
  const offset=delta.map((d,i)=>{
    if(bypass)return d;
    let distance=5, result=d;
    for(const p of [start,...targets]){
      if(!p||!Number.isFinite(p[i]))continue;
      const error=p[i]-start[i]-d;
      if(Math.abs(error)<distance){
        distance=Math.abs(error);result=p[i]-start[i];guides[i]=p[i];
      }
    }
    return result;
  });
  return {guides,offset};
}
