import {isDeepStrictEqual} from 'node:util';

// A name or a layer count alone cannot establish that these are the maps
// from this GLB. Older registrations have no seed, so bake them normally.
export function hasOriginalPaint(doc,metadata,sha){
  const {paint,source}=doc;
  if(!sha||metadata?.source_sha256!==sha||!metadata.importedLayer||
      source.format!=='glb'||metadata.material!==source.material||
      !paint||paint.layers?.length!==1||paint.materialGraph||paint.baseChannels||
      paint.surfaceBindings||paint.textureLayout||doc.modeling||
      (paint.workingColorSpace&&paint.workingColorSpace!=='srgb'))return false;
  return isDeepStrictEqual(paint.base,metadata.base)&&isDeepStrictEqual(paint.layers[0],metadata.importedLayer);
}
