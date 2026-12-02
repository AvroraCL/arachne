import {normalizeDesktopPreferences} from './uv-selection-geometry.mjs';

export const sceneOptions=(raw={})=>normalizeDesktopPreferences('display',raw);
export const SCENE_DEFAULTS=Object.freeze(sceneOptions());
