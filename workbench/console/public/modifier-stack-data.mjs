const localTypes=new Set(['solidify','mirror','array','subdivide','weightedNormals','autoBevel','decimate','curveDeform']);
export const stackModifier=s=>!!s&&!s.edge&&(localTypes.has(s.type)||['geometryNodes','shrinkwrap','difference','union','intersection'].includes(s.type));
export const linkable=s=>stackModifier(s)&&localTypes.has(s.type)&&!s.cageMoves&&!s.uniqueMaterial;
