use super::*;
use ag_psd::psd::LayerMaskData;

pub(super) struct Decoder<'a> {
    dir: &'a Path,
    profile: Option<&'a [u8]>,
    warnings: &'a mut Vec<String>,
    remaining: u64,
    count: usize,
}

impl<'a> Decoder<'a> {
    pub(super) fn new(
        dir: &'a Path,
        profile: Option<&'a [u8]>,
        warnings: &'a mut Vec<String>,
    ) -> Self {
        Self {
            dir,
            profile,
            warnings,
            remaining: MAX_PIXELS,
            count: 0,
        }
    }
    fn warn(&mut self, message: &str) {
        if !self.warnings.iter().any(|w| w == message) {
            self.warnings.push(message.into());
        }
    }
    // Lazy PSD channel decoding occurs outside the parser's allocation
    // budget. Bound every decoded rectangle including the mask beforehand.
    fn reserve(&mut self, w: f64, h: f64) -> Result<()> {
        if !(0.0..=8192.0).contains(&w) || !(0.0..=8192.0).contains(&h) {
            return Err("PSD 图层或蒙版尺寸超出范围".into());
        }
        self.remaining = self
            .remaining
            .checked_sub((w * h) as u64)
            .ok_or("PSD 解码后的图像过大")?;
        Ok(())
    }
    fn save(&self, mut data: PixelData) -> Result<String> {
        check_size(data.width, data.height)?;
        if data.data.len() != 4 * data.width as usize * data.height as usize {
            return Err("PSD 图层数据不完整".into());
        }
        if let Some(source) = self.profile {
            let target = icc::profile_bytes("srgb")?;
            if source != target {
                icc_pixels::convert_rgba_in_place(
                    data.data.as_chunks_mut::<4>().0,
                    source,
                    target,
                )?;
            }
        }
        let name = format!("{:04}.png", self.count);
        let mut out = BufWriter::new(File::create_new(self.dir.join(&name))?);
        let info =
            document_png::document_png_info(data.width, data.height, png::ColorType::Rgba, 1, &[]);
        document_png::encode_scanlines(info, &mut out, |stream| stream.write_all(&data.data))?;
        out.flush()?;
        Ok(name)
    }
    pub(super) fn composite(&mut self, data: PixelData) -> Result<Layer> {
        self.warn("PSD 仅包含合成图，已作为一层打开。");
        Ok(Layer {
            name: "背景".into(),
            visible: true,
            opacity: 1.0,
            blend: "normal".into(),
            x: 0,
            y: 0,
            clipped: false,
            file: Some(self.save(data)?),
            children: None,
        })
    }
    fn mask(
        &mut self,
        source: &Source,
        mask: &LayerMaskData,
        layer: &Layer,
        pixels: &mut PixelData,
    ) -> Result<()> {
        if mask.disabled == Some(true) {
            self.warn("未应用 PSD 中已停用的蒙版。");
            return Ok(());
        }
        if mask.user_mask_feather.unwrap_or_default() != 0.0 || mask.from_vector_data == Some(true)
        {
            return Err(format!("“{}”含羽化或矢量蒙版，请先在原软件应用蒙版", layer.name).into());
        }
        let left = mask.left.unwrap_or_default();
        let top = mask.top.unwrap_or_default();
        let w = mask.right.unwrap_or_default() - left;
        let h = mask.bottom.unwrap_or_default() - top;
        self.reserve(w, h)?;
        let bitmap = ag_psd::get_layer_mask_image_data(source)?;
        if w * h != 0.0 && bitmap.is_none() {
            return Err("PSD 缺少蒙版像素".into());
        }
        let default = mask.default_color.unwrap_or(255.0);
        let density = mask.user_mask_density.unwrap_or(1.0);
        // PSD layer and raster mask bounds use independent canvas origins.
        for (index, pixel) in pixels.data.chunks_exact_mut(4).enumerate() {
            let x = i64::from(layer.x) + (index % pixels.width as usize) as i64 - left as i64;
            let y = i64::from(layer.y) + (index / pixels.width as usize) as i64 - top as i64;
            let sample = bitmap
                .as_ref()
                .and_then(|data| {
                    if x < 0 || y < 0 || x >= i64::from(data.width) || y >= i64::from(data.height) {
                        return None;
                    }
                    data.data
                        .get(4 * (y as usize * data.width as usize + x as usize))
                })
                .map_or(default, |&v| f64::from(v));
            pixel[3] =
                (f64::from(pixel[3]) * (1.0 - density * (1.0 - sample / 255.0))).round() as u8;
        }
        self.warn("PSD 位图蒙版已应用到各自图层的透明度。");
        Ok(())
    }

    pub(super) fn layers(&mut self, records: &[Source], depth: usize) -> Result<Vec<Layer>> {
        if depth > MAX_DEPTH {
            return Err("PSD 图层组嵌套过深".into());
        }
        let mut layers = Vec::new();
        for source in records {
            self.count += 1;
            if self.count > MAX_LAYERS {
                return Err("PSD 图层数量过多".into());
            }
            let info = &source.additional_info;
            let name = info.name.clone().unwrap_or_default();
            let mode = source.blend_mode.unwrap_or(BlendMode::Normal);
            let blend = BLENDS
                .iter()
                .find(|(_, item)| *item == mode)
                .ok_or_else(|| format!("“{name}”包含不支持的 PSD 混合模式 {mode:?}"))?
                .0;
            let mut layer = Layer {
                name,
                clipped: source.clipping.unwrap_or_default(),
                visible: source.hidden != Some(true),
                opacity: source.opacity.unwrap_or(1.0) * info.fill_opacity.unwrap_or(1.0),
                blend: blend.into(),
                x: source.left.unwrap_or_default() as i32,
                y: source.top.unwrap_or_default() as i32,
                file: None,
                children: None,
            };
            if info
                .effects
                .as_ref()
                .is_some_and(|f| f.disabled != Some(true))
                || info.adjustment.is_some()
                || info.vector_mask.is_some()
                || info.real_mask.is_some()
                || info.knockout == Some(true)
                || info.filter_mask.is_some()
            {
                return Err(format!(
                    "“{}”含未支持的调整、蒙版或效果，请先在 PSD 副本中栅格化该层",
                    layer.name
                )
                .into());
            }
            if let Some(children) = &source.children {
                if info.mask.is_some() || layer.clipped {
                    return Err(
                        format!("“{}”有组蒙版或组剪贴，请先在副本中合并该组", layer.name).into(),
                    );
                }
                layer.children = Some(self.layers(children, depth + 1)?);
                layer.x = 0;
                layer.y = 0;
            } else {
                let w = source.right.unwrap_or_default() - f64::from(layer.x);
                let h = source.bottom.unwrap_or_default() - f64::from(layer.y);
                self.reserve(w, h)?;
                let special = info.text.is_some()
                    || info.placed_layer.is_some()
                    || info.vector_fill.is_some()
                    || info.vector_stroke.is_some();
                let mut pixels = match ag_psd::get_layer_image_data(source)? {
                    Some(data) => data,
                    None if !special && (w == 0.0 || h == 0.0) => PixelData {
                        width: 1,
                        height: 1,
                        data: vec![0; 4],
                    },
                    None => {
                        return Err(
                            format!("“{}”缺少栅格副本，请先在源文件栅格化此层", layer.name).into(),
                        )
                    }
                };
                if special {
                    self.warn("文字、形状和智能对象使用 PSD 内已有的像素副本，未加载外部文件。");
                }
                if let Some(mask) = &info.mask {
                    self.mask(source, mask, &layer, &mut pixels)?;
                }
                layer.file = Some(self.save(pixels)?);
            }
            layers.push(layer);
        }
        Ok(layers)
    }
}
