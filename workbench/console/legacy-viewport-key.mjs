import {createHash} from 'node:crypto';

// The original viewport format was keyed by the exporter bytes, including
// line endings. Preserve both cache identities when only the verifier changes.
const legacyExportFormats=[
  '4f288442d8fea3498ad964a551cd7fcf9721507591f86f8886cf17524968f1bf',
  '931f5b8bcdb391004d580142726c877ec72071853c3877938fe5f914f9a69ee7'
];

export function legacyViewportKeys(sourceSha256,material){
  return legacyExportFormats.map(format=>createHash('sha256')
    .update(JSON.stringify([sourceSha256,format,material])).digest('hex').slice(0,32));
}
