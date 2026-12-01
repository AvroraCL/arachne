import {processDrawingAdjustment} from './uv-selection-geometry.mjs';

const {adjustments,banks,blendGroups,...schema}=processDrawingAdjustment({operation:'schema'});
export const {curveChannels,hueFamilies,maxCurvePoints}=schema;
export const imageAdjustments=Object.freeze(adjustments);
export const imageAdjustmentBanks=banks;
export const imageBlendGroups=Object.freeze(blendGroups);
export const imageBlendModes=imageBlendGroups.flatMap(([,modes])=>modes.map(([id])=>id));

export const newImageAdjustment=kind=>processDrawingAdjustment({operation:'new',kind});
export const checkImageAdjustment=value=>processDrawingAdjustment({operation:'check',value});
export const imageAdjustmentRamp=value=>processDrawingAdjustment({operation:'ramp',value});
export const validImageAdjustmentField=(kind,key,value)=>processDrawingAdjustment({operation:'field',kind,key,value});
