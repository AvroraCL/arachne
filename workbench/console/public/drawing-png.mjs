// Binary PNG only. Rust also checks the IHDR dimensions, bit depth, channels,
// and decoded scanlines. Clipboard, JSON, SVG and photo formats have own limits.
export const pngFileLimit=(8192*8192*8+16*1024**2);
export const pngFileError='PNG 不能超过 8192 × 8192 像素及对应位深的文件容量（最高 528 MiB）';
export const pngProfileLimit=24*1024**2;
