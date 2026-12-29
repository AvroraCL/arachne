use super::samples::Samples;
use super::*;
use ag_psd::psd::LayerMaskData;

pub(super) struct Decoder<'a> {
    working: &'a str,
    wide: bool,
    dir: &'a Path,
    metadata: &'a resources::Metadata,
    warnings: &'a mut Vec<String>,
    remaining: u64,
    count: usize,
}

impl<'a> Decoder<'a> {
    pub(super) fn new(
        dir: &'a Path,
        metadata: &'a resources::Metadata,
        warnings: &'a mut Vec<String>,
        working: &'a str,
        wide: bool,
    ) -> Self {
        Self {
            working,
            wide,
            dir,
            metadata,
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
    pub(super) fn save(&self, data: Samples<'_>) -> Result<String> {
        let name = format!("{:04}.png", self.count);
        data.save(
            &self.dir.join(&name),
            self.metadata.profile.as_deref(),
            self.working,
        )?;
        Ok(name)
    }
    pub(super) fn composite(&mut self, data: Samples<'_>) -> Result<Layer> {
        self.warn("PSD 仅包含合成图，已作为一层打开。");
        Ok(Layer {
            name: "背景".into(),
            ..Layer::composite(self.save(data)?)
        })
    }
    fn mask(&mut self, source: &Source, mask: &LayerMaskData) -> Result<Mask> {
        if mask.from_vector_data == Some(true) {
            return Err(super::super::unsupported("暂不支持 PSD 的矢量蒙版"));
        }
        let left = mask.left.unwrap_or_default();
        let top = mask.top.unwrap_or_default();
        let w = mask.right.unwrap_or_default() - left;
        let h = mask.bottom.unwrap_or_default() - top;
        self.reserve(w, h)?;
        let base = mask.default_color.unwrap_or(255.0);
        let file = format!("mask-{:04}.png", self.count);
        samples::mask(
            source,
            [w as u32, h as u32],
            self.wide,
            base as u8,
            &self.dir.join(&file),
        )?;
        Ok(Mask {
            file,
            x: left as i32,
            y: top as i32,
            enabled: mask.disabled != Some(true),
            unlinked: source
                .additional_info
                .id
                .is_some_and(|id| self.metadata.unlinked.contains(&(id as u32))),
            // The exported PSD has explicit coverage under the visible
            // board. A later mask move can reveal the authored exterior.
            base: self
                .metadata
                .mask_base(source.additional_info.id, mask.default_color),
            density: self
                .metadata
                .density(source.additional_info.id, mask.user_mask_density),
            feather: mask.user_mask_feather.unwrap_or(0.0),
        })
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
                .ok_or_else(|| {
                    super::super::unsupported(format!("“{name}”包含不支持的 PSD 混合模式 {mode:?}"))
                })?
                .0;
            let position = info
                .id
                .is_some_and(|id| self.metadata.position.contains(&(id as u32)));
            let (editing, partial) = crate::layered::Editing::psd(source, position);
            if partial {
                self.warn("已作为置入图像导入，PSD 单独的像素或透明度锁定未保留。");
            }
            let mut layer = Layer {
                editing,
                keep_extent: false,
                name,
                srgb_blend: !info
                    .id
                    .is_some_and(|id| self.metadata.linear.contains(&(id as u32))),
                mask: None,
                clipped: source.clipping.unwrap_or_default(),
                visible: source.hidden != Some(true),
                opacity: self.metadata.opacity(info.id, source.opacity)
                    * info.fill_opacity.unwrap_or(1.0),
                blend: blend.into(),
                x: source.left.unwrap_or_default() as i32,
                y: source.top.unwrap_or_default() as i32,
                file: None,
                children: None,
            };
            // Photoshop writes full-range sliders even when Blend If is off.
            // Check both halves of each slider on the layer and its backdrop.
            if info.blending_ranges.as_ref().is_some_and(|ranges| {
                let full = [0., 0., 255., 255.];
                ranges.composite_gray_blend_source != full
                    || ranges.composite_graph_blend_destination_range != full
                    || ranges
                        .ranges
                        .iter()
                        .any(|channel| channel.source_range != full || channel.dest_range != full)
            }) {
                return Err(super::super::unsupported(format!(
                    "“{}”含 PSD 混合条件，按普通图层打开会改变画面",
                    layer.name
                )));
            }
            // A present brst block can represent a single restriction even
            // if the decoder leaves the final channel index out of its list.
            if info.channel_blending_restrictions.is_some() {
                return Err(super::super::unsupported(format!(
                    "“{}”限制了参与混合的颜色通道，按普通图层打开会改变颜色",
                    layer.name
                )));
            }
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
                return Err(super::super::unsupported(format!(
                    "“{}”含暂不支持的调整、蒙版或效果",
                    layer.name
                )));
            }
            if let Some(mask) = &info.mask {
                layer.mask = Some(self.mask(source, mask)?);
            }
            if let Some(children) = &source.children {
                if layer.clipped {
                    return Err(super::super::unsupported(format!(
                        "暂不支持“{}”的组剪贴",
                        layer.name
                    )));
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
                let pixels = match Samples::layer(source, [w as u32, h as u32], self.wide)? {
                    Some(data) => data,
                    None if !special && (w == 0.0 || h == 0.0) => Samples::empty(self.wide),
                    None if special => {
                        return Err(super::super::unsupported(format!(
                            "“{}”没有可编辑的栅格副本",
                            layer.name
                        )))
                    }
                    None => {
                        return Err(
                            format!("“{}”缺少栅格副本，请先在源文件栅格化此层", layer.name).into(),
                        )
                    }
                };
                if special {
                    self.warn("文字、形状和智能对象使用 PSD 内已有的像素副本，未加载外部文件。");
                }
                layer.file = Some(self.save(pixels)?);
            }
            layers.push(layer);
        }
        Ok(layers)
    }
}
