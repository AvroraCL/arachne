// Review a pair of welded faces in the existing material / UV split view.
// The SVGs use the same projection and camera events as the cross-seam pen.
export function showSeam({model,uv,viewport,svg,hint,button,render},issue){
  let side=0;
  const colors=['#ff9b42','#64cfff'];
  const draw=()=>{
    for(const pane of [model,uv]){
      pane.overlay.replaceChildren();
      const triangles=pane===model?issue.triangles:issue.uvFaces;
      for(const i of [1-side,side]){
        const vertices=triangles[i].map(pane.point);
        if(vertices.some(p=>!p))continue;
        const path=svg(pane.overlay,'path',{d:'M'+vertices.join('L')+'Z',stroke:colors[i],
          'stroke-width':i===side?2.5:1.5,fill:colors[i],'fill-opacity':i===side?.28:.1});
        path.dataset.seamFace=issue.faces[i];
      }
    }
  };
  const focus=i=>{
    side=i;
    viewport.focusSeam(issue.triangles[i]);
    hint.textContent=issue.object+'　面 '+issue.faces.join(' / ')+'　'+issue.independentPairs+' 对采样　过滤后平均 ΔE '+issue.filtered2k.mean.toFixed(1);
    render();
  };
  button('面 A',()=>focus(0));button('面 B',()=>focus(1));
  focus(0);
  return {draw};
}
