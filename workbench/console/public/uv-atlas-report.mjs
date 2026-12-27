// Match the island sequence in uvTopology. Primitive-local IDs restart at
// every material primitive, so a raw island ID alone is not a stable label.
export function showAtlasReport(host,rows,layout,coords,canvas,[left,top]=[0,0]){
  const indexes=[];
  let next=1;
  for(const part of layout){
    const ids=new Map();
    for(const id of part.islands)if(!ids.has(id))ids.set(id,next++);
    indexes.push(ids);
  }
  const number=row=>indexes[row.part].get(row.island);
  const entries=rows.slice().sort((a,b)=>number(a)-number(b));
  const detail=entries.every(row=>row.minimum);
  host.hidden=false;
  host.innerHTML='<table><thead><tr><th>岛</th><th title="平均纹素密度，处理前 → 处理后">平均 px/m</th>'+
    (detail?'<th title="采样最稀疏方向上的最低密度，处理前 → 处理后。值越大越能保留细线">最低 px/m</th>':'')+
    '<th title="最大拉伸倍数，处理前 → 处理后">峰值拉伸</th><th title="拉伸达到 1.5 倍的三角面数，处理前 → 处理后">≥1.5× 面</th></tr></thead><tbody></tbody></table>';
  const body=host.querySelector('tbody'),pageSize=6;
  let old=null,image=null,page=0;
  const g=canvas.getContext('2d');
  function highlight(index){
    if(old===index)return;
    if(!image){
      image=document.createElement('canvas');
      image.width=canvas.width;image.height=canvas.height;
      image.getContext('2d').drawImage(canvas,0,0);
    }
    if(old!==null){
      g.clearRect(0,0,canvas.width,canvas.height);
      g.drawImage(image,0,0);
    }
    old=index;
    if(index===null)return;
    const {part,island}=entries[index];
    const data=coords[part],ids=layout[part].islands;
    g.save();g.beginPath();
    for(let i=0;i<ids.length;i++)if(ids[i]===island){
      for(let j=0;j<3;j++){
        const [x,y]=data[3*i+j];
        if(j)g.lineTo((x-left)*canvas.width,(y-top)*canvas.height);
        else g.moveTo((x-left)*canvas.width,(y-top)*canvas.height);
      }
      g.closePath();
    }
    g.strokeStyle='#b7e5ff';g.lineWidth=3;g.stroke();g.restore();
  }
  function pager(label,offset){
    const button=document.createElement('button');
    button.type='button';button.textContent=label;
    button.addEventListener('click',()=>{page+=offset;render();});
    return button;
  }
  const prev=pager('上一页',-1),more=pager('下一页',1),status=document.createElement('span');
  if(entries.length>pageSize){
    const bar=document.createElement('div');
    bar.append(prev,status,more);host.append(bar);
  }
  function render(){
    const start=page*pageSize;
    highlight(null);body.replaceChildren();
    prev.disabled=!start;more.disabled=start+pageSize>=entries.length;
    status.textContent=(page+1)+' / '+Math.ceil(entries.length/pageSize);
    entries.slice(start,start+pageSize).forEach((row,i)=>{
      const tr=body.insertRow();
      tr.tabIndex=0;
      tr.insertCell().textContent=number(row);
      const cell=(pair,format=String)=>{
        const td=tr.insertCell();
        const now=document.createElement('span');
        now.textContent='→ '+format(pair[1]);
        td.append(String(format(pair[0]))+' ',now);
        return td;
      };
      const [before,after]=row.density;
      const density=cell(row.density,n=>n||'—');
      if(before&&after){
        const pct=Math.round(after/before*100);
        density.title='密度约为原来的 '+pct+'%，面积约为原来的 '+Math.round((after/before)**2*100)+'%';
        if(pct<100)density.classList.add('uv-density-loss');
      }
      if(detail){
        const minimum=cell(row.minimum);
        if(row.minimum[1]<row.minimum[0])minimum.classList.add('uv-density-loss');
      }
      cell(row.peak,n=>n?n.toFixed(2)+'×':'—');
      cell(row.hot);
      tr.onpointerenter=tr.onfocus=()=>highlight(start+i);
      tr.onpointerleave=tr.onblur=()=>{if(old===start+i)highlight(null);};
    });
    host.scrollTop=0;
  }
  render();
}
