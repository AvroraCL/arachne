import {isDeepStrictEqual} from 'node:util';
import {matchesOriginalPaint} from './public/source-uv-channels.mjs';

export function hasOriginalPaint(doc,metadata,sha){
  return matchesOriginalPaint(doc,metadata,sha,isDeepStrictEqual);
}
