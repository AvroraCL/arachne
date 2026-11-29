// Scene-linear RGB. The transforms are from the Linear Rec.709 space in Blender's
// OpenColorIO configuration. ACES uses chromatic adaptation to the ACES white.
const d65=[.3127,.3290],acesWhite=[.32168,.33767];
export const defaultExrSpace='lin_rec709_scene';
export const exrSpaces=Object.freeze({
  lin_rec709_scene:{label:'线性 sRGB / Rec.709',primaries:[.64,.33,.30,.60,.15,.06,...d65]},
  lin_p3d65_scene:{label:'线性 P3-D65',primaries:[.68,.32,.265,.69,.15,.06,...d65],
    matrix:[.822461963,.177538067,0,.033194181,.966805816,0,.017082615,.072397441,.910519898]},
  lin_rec2020_scene:{label:'线性 Rec.2020',primaries:[.708,.292,.170,.797,.131,.046,...d65],
    matrix:[.627403915,.329283059,.043313064,.069097251,.919540346,.011362221,.016391458,.088013351,.895595253]},
  lin_adobergb_scene:{label:'线性 Adobe RGB',primaries:[.64,.33,.21,.71,.15,.06,...d65],
    matrix:[.715125620,.284874409,0,0,1,0,0,.041161969,.958838046]},
  lin_ap1_scene:{label:'ACEScg（AP1）',primaries:[.713,.293,.165,.830,.128,.044,...acesWhite],
    matrix:[.613097429,.339523166,.047379464,.070193708,.916353881,.013452359,.020615593,.109569795,.869814634]},
  lin_ap0_scene:{label:'ACES2065-1（AP0）',primaries:[.73470,.26530,0,1,.00010,-.07700,...acesWhite],
    matrix:[.439632982,.382988721,.177378327,.089776434,.813439429,.096784092,.017541170,.111546576,.870912254]}
});

export function fillExrSpaceSelect(select){
  select.replaceChildren(...Object.entries(exrSpaces).map(([id,spec])=>new Option(spec.label,id)));
}
