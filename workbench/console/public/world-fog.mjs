// Integrate exponential density along a finite segment or to the sky.
export const heightFog=`
vec4 worldFog(vec3 origin,vec3 direction,float distanceToHit,bool sky,vec3 sun){
  float base=density*.0025*exp(clamp((seaLevel-origin.y)/65.,-14.,8.));
  float optical;
  if(sky){
    optical=base*65./max(.004,direction.y);
  }else{
    float dy=clamp(direction.y*distanceToHit/65.,-14.,14.);
    float mean=abs(dy)<.001?1.:(1.-exp(-dy))/dy;
    optical=base*distanceToHit*mean;
  }
  float phase=pow(max(dot(direction,sun),0.),6.);
  return vec4(mix(vec3(.49,.59,.72),vec3(1.38,.86,.46),phase),1.-exp(-optical));
}`;
