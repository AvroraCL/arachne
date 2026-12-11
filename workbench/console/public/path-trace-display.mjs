import {projectTone} from './path-trace-lighting.mjs';
import {displayParameters,renderAppearanceDefaults} from './render-appearance.mjs';

const transforms=new WeakMap();
const displayCode=`
  uniform float arachneInverseGamma;
  uniform float arachneContrast;
  vec3 arachneDisplayLook(vec3 linearColor) {
    if (arachneInverseGamma == 1. && arachneContrast == 1.) return linearColor;
    // Apply the look in the same reference space on every monitor and export.
    // Extend the transfer curves through zero to retain out-of-sRGB colors.
    vec3 encoded = sign(linearColor) * sRGBTransferOETF(vec4(abs(linearColor), 1.)).rgb;
    vec3 adjusted = sign(encoded) * pow(abs(encoded), vec3(arachneInverseGamma));
    adjusted = .5 + (adjusted - .5) * arachneContrast;
    return sign(adjusted) * sRGBTransferEOTF(vec4(abs(adjusted), 1.)).rgb;
  }
`;

export function setPathTraceDisplay(material,appearance=renderAppearanceDefaults,denoised=false){
  let uniforms=transforms.get(material);
  if(!uniforms){
    uniforms={arachneInverseGamma:{value:1},arachneContrast:{value:1}};
    const shader=material.fragmentShader;
    const anchor=denoised?'#include <colorspace_fragment>':'return linearToOutputTexel( res );';
    const rgb=denoised?'gl_FragColor.rgb':'res.rgb';
    if(!shader.includes(anchor))throw Error('路径追踪显示着色器不兼容');
    Object.assign(material.uniforms,uniforms);
    material.fragmentShader=displayCode+shader.replace(anchor,`
      ${rgb} = arachneDisplayLook(${rgb});
      ${anchor}`);
    material.needsUpdate=true;
    transforms.set(material,uniforms);
  }
  const [exposure,gamma,contrast]=displayParameters(appearance);
  uniforms.arachneInverseGamma.value=gamma;
  uniforms.arachneContrast.value=contrast;
  return exposure;
}

export function drawPathTrace(engine,renderer,appearance){
  const {toneMapping,toneMappingExposure}=renderer;
  const exposure=setPathTraceDisplay(engine._quad.material,appearance||renderAppearanceDefaults);
  if(appearance)Object.assign(renderer,projectTone(appearance,exposure));
  try{engine.renderSample();}
  finally{Object.assign(renderer,{toneMapping,toneMappingExposure});}
}

export function completedPathTraceTarget(engine){
  const target=engine.target,pair=engine._pathTracer?._blendTargets;
  // Version 0.0.24 exposes the first alpha buffer even on even passes.
  return pair?.[1]===target&&Number.isInteger(engine.samples)&&engine.samples%2===0?pair[0]:target;
}

// Keep original coverage and partially transparent edges in both outputs.
export function restoreTraceAlpha(pixels,source,transparent){
  if(!(pixels instanceof Float32Array)||pixels.length!==source.length)throw Error('降噪结果格式无效');
  for(let i=3;i<pixels.length;i+=4){
    if(transparent&&source[i]<.99999){
      pixels[i-3]=source[i-3];pixels[i-2]=source[i-2];pixels[i-1]=source[i-1];
    }
    pixels[i]=source[i];
  }
}
