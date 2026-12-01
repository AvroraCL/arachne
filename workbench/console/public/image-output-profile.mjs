import {checkIccUpload,iccUploadLimit} from './uv-selection-geometry.mjs';

export const outputProfileLimit=iccUploadLimit();
export const outputProfileMode=checkIccUpload;
