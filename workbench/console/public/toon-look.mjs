// Unitless light weights, pixel outline and fringe, world-space focus distance.
export function toonLook(head='',materials={}){
  return {enabled:true,bands:3,shadow:.48,lightAngle:-36,outline:1.25,distanceFade:.35,
    face:.85,hair:.7,eye:.9,rim:.34,bloom:.18,aperture:0,focus:0,fringe:0,head,materials};
}
