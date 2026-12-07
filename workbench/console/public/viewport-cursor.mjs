import {Vector3} from 'three';

const unit=20;
// Blender X, Y, Z expressed in the viewport's Y-up coordinates.
const axes=[
  {direction:new Vector3(1,0,0),colors:['#ff3352','#c32a40']},
  {direction:new Vector3(0,0,-1),colors:['#8bdc00','#6caa04']},
  {direction:new Vector3(0,1,0),colors:['#2890ff','#2270c3']}
];

export function createSceneCursor(host){
  const mark=document.createElement('span');
  mark.className='viewport-scene-cursor';mark.setAttribute('aria-hidden','true');mark.hidden=true;
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','-21 -21 42 42');svg.setAttribute('fill','none');
  mark.append(svg);host.append(mark);
  function path(color){
    const node=document.createElementNS(svg.namespaceURI,'path');
    node.setAttribute('stroke',color);svg.append(node);return node;
  }
  const ring=[path('#f00'),path('#fff')],segments=['',''];
  const corner=i=>[10*Math.cos(i*Math.PI/6),-10*Math.sin(i*Math.PI/6)].join(' ');
  for(let i=0;i<12;i++)segments[i%2]+='M'+corner(i)+'L'+corner(i+1);
  ring.forEach((node,i)=>node.setAttribute('d',segments[i]));

  const arms=axes.flatMap(({direction,colors})=>[1,-1].map((sign,i)=>({
    direction,sign,stem:path('#000'),tip:path(colors[i])
  })));
  const center=new Vector3(),projected=new Vector3(),point=new Vector3();
  let lastFrame='';
  return {
    update(camera,location,width,height,cameraKey){
      if(!camera||!location||!width||!height){mark.hidden=true;lastFrame='';return;}
      const frame=[cameraKey,width,height,...location].join('|');
      if(lastFrame===frame)return;
      lastFrame=frame;
      const [x,y,z]=location;
      center.set(x,z,-y);
      const depth=-point.copy(center).applyMatrix4(camera.matrixWorldInverse).z;
      projected.copy(center).project(camera);
      mark.hidden=depth<camera.near||Math.abs(projected.x)>1||Math.abs(projected.y)>1;
      if(mark.hidden)return;
      const cx=(1+projected.x)*width/2,cy=(1-projected.y)*height/2;
      mark.style.transform=`translate(${cx}px,${cy}px) translate(-50%,-50%)`;
      const scale=2*unit*(camera.isPerspectiveCamera?depth:1)/(height*camera.projectionMatrix.elements[5]);
      for(const {direction,sign,stem,tip} of arms){
        const endpoint=fraction=>{
          point.copy(center).addScaledVector(direction,sign*scale*fraction).project(camera);
          return [(point.x-projected.x)*width/2,(projected.y-point.y)*height/2].join(' ');
        };
        const split=endpoint(.85);
        stem.setAttribute('d','M'+endpoint(.25)+'L'+split);
        tip.setAttribute('d','M'+split+'L'+endpoint(1));
      }
    },
    remove(){mark.remove();}
  };
}
