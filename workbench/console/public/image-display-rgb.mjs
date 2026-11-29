import {defaultExrSpace,exrSpaces} from './render-exr-color.mjs';
import {convertDisplayRGB} from './image-move-kernel.mjs';
// D50-adapted RGB colorants of the bundled ICC profiles, multiplied by the
// inverse sRGB colorant matrix. Clipping applies only after conversion to the display target.
const rec2020=[1.66036035,-.58746738,-.07289297,-.12439522,1.13276038,-.00836516,-.01812828,-.10059072,1.118719];
const grayMatrix=[.2126,.7152,.0722,.2126,.7152,.0722,.2126,.7152,.0722];
const toSRGB={
  'gray-g22':grayMatrix,'gray-linear':grayMatrix,
  'rec709':[.99991849,.00009716,-.00001566,.00008821,.9999266,-.00001481,.00001097,.00000809,.99998095],
  'rec2020':rec2020,'rec2020-g24':rec2020,'linear-srgb':[1,0,0,0,1,0,0,0,1],
  'eci-rgb-v2':[1.52001043,-.44880075,-.07125750,-.02263178,.98151958,.04112713,-.02651847,-.02972066,1.05623803],
  'dci-p3':[1.15743957,-.15484122,-.00259835,-.04140836,1.04547255,-.00406419,-.01801717,-.07859357,1.09661074],
  'acescg':[1.70494801,-.62164526,-.08330275,-.13011616,1.14067849,-.01056233,-.02396787,-.12897918,1.15294705],
  'aces2065-1':[2.52154161,-1.13394309,-.38757385,-.27628209,1.37253264,-.09627978,-.01533337,-.1529886,1.16832546],
  'display-p3':[1.2248652,-.2248408,-.0000244,-.0419525,1.041974,-.0000215,-.0196194,-.0786357,1.0982551],
  'adobe-rgb':[1.3982751,-.3982212,-.0000539,.0001025,.9998916,.0000059,.0000325,-.0429497,1.0429172],
  'prophoto-rgb':[2.0342011,-.7274671,-.306734,-.2286419,1.2316059,-.002964,-.0085179,-.1532819,1.1617999]
};
toSRGB['rec709-g24']=toSRGB['linear-srgb'];
toSRGB['linear-prophoto-rgb']=toSRGB['prophoto-rgb'];
toSRGB['linear-p3']=toSRGB['display-p3'];
toSRGB['linear-rec2020']=rec2020;
toSRGB['linear-adobe-rgb']=toSRGB['adobe-rgb'];
// Linear sRGB to Display P3 from those same packaged ICC colorants.
const srgbToP3=[.822495627,.177482652,.00002172,.03311608,.966864215,.000019705,.01706429,.072398638,.910537071];
const toP3=Object.fromEntries(Object.entries(toSRGB).map(([space,m])=>[space,
  Array.from({length:9},(_,i)=>{
    const row=Math.floor(i/3)*3,column=i%3;
    return srgbToP3[row]*m[column]+srgbToP3[row+1]*m[column+3]+srgbToP3[row+2]*m[column+6];
  })
]));

export function preferredDisplaySpace(){
  return globalThis.matchMedia?.('(color-gamut: p3)').matches?'display-p3':'srgb';
}

// Raw data, masks and sRGB samples go to the browser as tagged sRGB ImageData.
export function imageDisplaySpace(space,canvasSpace){
  return hasWideGamut(space)&&canvasSpace==='display-p3'?'display-p3':'srgb';
}
export function displayColorCss(hex,space){
  if(!Object.hasOwn(toSRGB,space))return hex;
  const target=imageDisplaySpace(space,preferredDisplaySpace());
  const rgb=hex.slice(1).match(/../g).map(n=>parseInt(n,16));
  const display=new Uint8ClampedArray(4);
  writeDisplayRGB(display,[...rgb,255],space,false,target);
  const values=[...display.subarray(0,3)];
  return target==='display-p3'?'color(display-p3 '+values.map(v=>v/255).join(' ')+')':'rgb('+values.join(' ')+')';
}

export function setWorkingSwatch(input,space){
  if(space!=='srgb'&&!Object.hasOwn(toSRGB,space)){
    delete input.dataset.workingSpace;input.style.removeProperty('--working-swatch');return;
  }
  input.dataset.workingSpace=space;
  input.style.setProperty('--working-swatch',displayColorCss(input.value,space));
}
const decoders=new Map();
let encoded;
export function hasWideGamut(space){
  return Boolean(toSRGB[space])&&toSRGB[space]!==grayMatrix&&space!=='rec709'&&space!=='rec709-g24'&&space!=='linear-srgb';
}

function outsideSRGB(m,r,g,b){
  for(let row=0;row<9;row+=3){
    const value=m[row]*r+m[row+1]*g+m[row+2]*b;
    // Ignore tiny excursions from rounding ICC matrix tags (signed 16.16).
    if(value<-.0002||value>1.0002)return true;
  }
  return false;
}

const powerCurve={'gray-g22':2.2,'dci-p3':2.6,'rec2020-g24':2.4,'rec709-g24':2.4,'adobe-rgb':563/256};
const linearSpaces=new Set(['gray-linear','linear-srgb','linear-p3','linear-rec2020','linear-adobe-rgb','linear-prophoto-rgb','acescg','aces2065-1']);
const videoCurve={'rec709':.909912109375,'rec2020':.90966796875};
export function decodeComponent(x,space){
  if(linearSpaces.has(space))return x;
  if(powerCurve[space])return x**powerCurve[space];
  const a=videoCurve[space];
  if(a)return x<.081?x/4.5:(a*x+1-a)**(1/.45);
  if(space==='eci-rgb-v2')return x<=.08?x*(2700/24389):((x+.16)/1.16)**3;
  if(space==='prophoto-rgb')return x<1/32?x/16:x**1.8;
  return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;
}
export function encodeComponent(x,space){
  if(linearSpaces.has(space))return x;
  if(powerCurve[space])return x**(1/powerCurve[space]);
  const a=videoCurve[space];
  if(a)return x<.018?x*4.5:(x**.45-1+a)/a;
  if(space==='eci-rgb-v2')return x<=(6/29)**3?x*(24389/2700):1.16*Math.cbrt(x)-.16;
  if(space==='prophoto-rgb')return x<1/512?x*16:x**(1/1.8);
  return x<=.0031308?x*12.92:1.055*x**(1/2.4)-.055;
}

// ICC PCS coordinates from the shared sRGB profile. Colorants are D50-adapted.
const srgbXYZ=[.43603516,.38510132,.14306641,.22244263,.71693420,.06062317,.01390076,.09707642,.71392822];
const d50=[.96420288,1,.82490540],delta=6/29;
const transform3=(m,[x,y,z])=>[m[0]*x+m[1]*y+m[2]*z,m[3]*x+m[4]*y+m[5]*z,m[6]*x+m[7]*y+m[8]*z];
function inverse3([a,b,c,d,e,f,g,h,i]){
  const adj=[e*i-f*h,c*h-b*i,b*f-c*e,f*g-d*i,a*i-c*g,c*d-a*f,d*h-e*g,b*g-a*h,a*e-b*d];
  const det=a*adj[0]+b*adj[3]+c*adj[6];
  return adj.map(x=>x/det);
}
const fromXYZ=inverse3(srgbXYZ),fromSRGB=new Map();
export function linearSRGBToWorkingMatrix(space){
  if(!fromSRGB.has(space))fromSRGB.set(space,inverse3(toSRGB[space]));
  return fromSRGB.get(space);
}
const identity=[1,0,0,0,1,0,0,0,1];
const sceneSpaces={srgb:defaultExrSpace,rec709:defaultExrSpace,'rec709-g24':defaultExrSpace,'linear-srgb':defaultExrSpace,
  'gray-linear':defaultExrSpace,'gray-g22':defaultExrSpace,'display-p3':'lin_p3d65_scene','linear-p3':'lin_p3d65_scene',
  rec2020:'lin_rec2020_scene','rec2020-g24':'lin_rec2020_scene','linear-rec2020':'lin_rec2020_scene',
  'adobe-rgb':'lin_adobergb_scene','linear-adobe-rgb':'lin_adobergb_scene',acescg:'lin_ap1_scene','aces2065-1':'lin_ap0_scene'};
export function preferredExrSpace(space){return sceneSpaces[space]??defaultExrSpace;}
export function documentExrMatrix(space,destination){
  if(sceneSpaces[space]===destination)return identity;
  const source=sceneSpaces[space]?inverse3(exrSpaces[sceneSpaces[space]].matrix??identity):toSRGB[space];
  const target=exrSpaces[destination].matrix??identity;
  return Array.from({length:9},(_,i)=>{
    const row=Math.floor(i/3)*3,col=i%3;
    return target[row]*source[col]+target[row+1]*source[col+3]+target[row+2]*source[col+6];
  });
}
export function workingHexToLab(hex,space){
  const linear=hex.slice(1).match(/../g).map(n=>decodeComponent(parseInt(n,16)/255,space));
  const xyz=transform3(srgbXYZ,toSRGB[space]?transform3(toSRGB[space],linear):linear);
  const [x,y,z]=xyz.map((v,i)=>{
    const t=v/d50[i];
    return t>delta**3?Math.cbrt(t):t/(3*delta**2)+4/29;
  });
  return [116*y-16,500*(x-y),200*(y-z)];
}
export function labToWorkingHex([l,a,b],space){
  const y=(l+16)/116;
  const xyz=[y+a/500,y,y-b/200].map((v,i)=>d50[i]*(v>delta?v**3:3*delta**2*(v-4/29)));
  const rgb=transform3(fromXYZ,xyz);
  const linear=toSRGB[space]?transform3(linearSRGBToWorkingMatrix(space),rgb):rgb;
  const clipped=linear.some(n=>n<-.0002||n>1.0002);
  const hex='#'+linear.map(n=>Math.round(255*encodeComponent(Math.max(0,Math.min(1,n)),space)).toString(16).padStart(2,'0')).join('');
  return {hex,clipped};
}

export function writeDisplayRGB(target,pixels,space,warnGamut=false,outputSpace='srgb'){
  const p3=outputSpace==='display-p3',m=(p3?toP3:toSRGB)[space];
  if(!m||p3&&space==='display-p3'&&!warnGamut){if(target!==pixels)target.set(pixels);return;}
  if(!encoded)encoded=Uint8Array.from({length:65536},(_,i)=>{
    const x=i/65535;
    return Math.round(255*(x<=.0031308?12.92*x:1.055*x**(1/2.4)-.055));
  });
  if(!decoders.has(space))decoders.set(space,Float64Array.from({length:256},(_,i)=>decodeComponent(i/255,space)));
  const linear=decoders.get(space);
  const warning=warnGamut?(p3?0x50b1f3:0x36adff):0;
  // Single swatches and the first frame during module startup stay synchronous.
  if(pixels.length>=4096&&pixels.subarray&&
     convertDisplayRGB(target,pixels,linear,encoded,m,toSRGB[space],warning))return;
  const byte=x=>encoded[Math.round(Math.max(0,Math.min(1,x))*65535)];
  for(let i=0;i<pixels.length;i+=4){
    const r=linear[pixels[i]],g=linear[pixels[i+1]],b=linear[pixels[i+2]];
    const red=m[0]*r+m[1]*g+m[2]*b,green=m[3]*r+m[4]*g+m[5]*b,blue=m[6]*r+m[7]*g+m[8]*b;
    const outside=warnGamut&&pixels[i+3]>0&&outsideSRGB(toSRGB[space],r,g,b);
    target[i]=outside?(p3?243:255):byte(red);
    target[i+1]=outside?(p3?177:173):byte(green);
    target[i+2]=outside?(p3?80:54):byte(blue);
    target[i+3]=pixels[i+3];
  }
}
