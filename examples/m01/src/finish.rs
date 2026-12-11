//! Original stencils in local face coordinates. Separate monochrome plates let
//! the artist change inks in the workbench without repainting the markings.
use serde_json::Value;
use std::{fs::File, io::BufWriter, path::Path};
const SIDE: usize = 4096;
struct Plate(Vec<u8>);
impl Plate {
    fn new() -> Self {
        Self(vec![0; SIDE * SIDE])
    }
    fn save(&self, dir: &Path, name: &str) {
        assert!(self.0.iter().any(|&v| v != 0));
        let mut e = png::Encoder::new(
            BufWriter::new(File::create(dir.join(format!("{name}.png"))).unwrap()),
            SIDE as u32,
            SIDE as u32,
        );
        e.set_color(png::ColorType::Grayscale);
        e.set_depth(png::BitDepth::Eight);
        e.write_header().unwrap().write_image_data(&self.0).unwrap();
    }
}
#[derive(Clone, Copy)]
struct Face(f32, f32, f32, f32);
impl Face {
    fn at(&self, x: f32, y: f32) -> (i32, i32) {
        ((self.0 + x * self.2) as i32, (self.1 + y * self.3) as i32)
    }
    fn rect(&self, m: &mut Plate, x: f32, y: f32, w: f32, h: f32, v: u8) {
        let (a, b) = self.at(x, y);
        let (c, d) = self.at(x + w, y + h);
        for j in b..d.max(b + 1) {
            let i = j as usize * SIDE;
            m.0[i + a as usize..i + c.max(a + 1) as usize].fill(v);
        }
    }
    fn text(&self, m: &mut Plate, label: &str, x: f32, y: f32, w: f32, h: f32) {
        let dx = w / (6 * label.len() - 1) as f32;
        for (i, c) in label.chars().enumerate() {
            let rows = match c {
                'M' => [17, 27, 31, 21, 17, 17, 17],
                '0' => [14, 17, 17, 17, 17, 17, 14],
                '1' => [4, 12, 28, 4, 4, 4, 31],
                '-' => [0, 0, 0, 31, 0, 0, 0],
                '2' => [30, 1, 1, 14, 16, 16, 31],
                '3' => [30, 1, 1, 14, 1, 1, 30],
                '4' => [2, 6, 10, 18, 31, 2, 2],
                'A' => [14, 17, 17, 31, 17, 17, 17],
                'R' => [30, 17, 17, 30, 20, 18, 17],
                'C' => [15, 16, 16, 16, 16, 16, 15],
                'H' => [17, 17, 17, 31, 17, 17, 17],
                'N' => [17, 25, 25, 21, 19, 19, 17],
                'E' => [31, 16, 16, 30, 16, 16, 31],
                'F' => [31, 16, 16, 30, 16, 16, 16],
                'L' => [16, 16, 16, 16, 16, 16, 31],
                'T' => [31, 4, 4, 4, 4, 4, 4],
                _ => panic!("unknown glyph {c}"),
            };
            for (j, row) in rows.into_iter().enumerate() {
                for k in 0..5 {
                    if row & (16 >> k) != 0 {
                        self.rect(
                            m,
                            x + (i * 6 + k) as f32 * dx,
                            y + j as f32 * h / 7.,
                            dx * 1.12,
                            h / 7. * 1.05,
                            255,
                        );
                    }
                }
            }
        }
    }
    fn stripes(&self, m: &mut Plate, x: f32, y: f32, w: f32, h: f32, count: usize) {
        for i in 0..count {
            for j in 0..100 {
                let t = j as f32 / 100.;
                self.rect(
                    m,
                    x + (i as f32 + 0.6 * (1. - t)) * w / (count + 1) as f32,
                    y + t * h,
                    w * 0.55 / (count + 1) as f32,
                    h * 0.013,
                    255,
                );
            }
        }
    }
}
fn rng(s: &mut u32) -> f32 {
    *s ^= *s << 13;
    *s ^= *s >> 17;
    *s ^= *s << 5;
    (*s >> 8) as f32 / 16777216.
}
pub fn masks(dir: &Path, atlas: &[Value]) {
    let mut seed = 71628;
    for (slot, material) in atlas.iter().enumerate() {
        if slot > 1 {
            continue;
        }
        let mut ink = Plate::new();
        let mut signal = Plate::new();
        let mut scuff = Plate::new();
        let mut dust = Plate::new();
        for obj in material["parts"].as_array().unwrap() {
            let name = obj["name"].as_str().unwrap();
            for tile in obj["faces"].as_array().unwrap() {
                let side = tile[0].as_str().unwrap();
                let [x, y, r, b] =
                    [1, 2, 3, 4].map(|i| tile[i].as_f64().unwrap() as f32 * SIDE as f32);
                let f = Face(x, y, r - x, b - y);
                if name == "Service" && side == "top" {
                    f.rect(&mut signal, 0.10, 0.13, 0.80, 0.10, 255);
                    f.rect(&mut ink, 0.10, 0.245, 0.8, 0.016, 255);
                    f.text(&mut ink, "M-01", 0.11, 0.34, 0.77, 0.24);
                    f.text(&mut ink, "ARACHNE", 0.12, 0.65, 0.52, 0.065);
                    f.stripes(&mut signal, 0.11, 0.78, 0.43, 0.073, 7);
                    for i in 0..19 {
                        f.rect(
                            &mut ink,
                            0.68 + i as f32 * 0.011,
                            0.66,
                            0.003 + rng(&mut seed) * 0.006,
                            0.17,
                            255,
                        );
                    }
                }
                if (name == "Flank_L" && side == "left") || (name == "Flank_R" && side == "right") {
                    f.text(&mut ink, "M-01", 0.11, 0.24, 0.52, 0.37);
                    f.rect(&mut ink, 0.11, 0.69, 0.51, 0.04, 255);
                    f.stripes(&mut signal, 0.67, 0.23, 0.23, 0.51, 3);
                }
                if name == "Cowl" && side == "top" {
                    f.stripes(&mut signal, 0.34, 0.33, 0.18, 0.30, 3);
                    f.text(&mut ink, "01", 0.54, 0.35, 0.12, 0.26);
                }
                if name.ends_with("_Guard")
                    && side
                        == if name.starts_with('R') {
                            "right"
                        } else {
                            "left"
                        }
                {
                    f.text(&mut ink, &name[..2], 0.26, 0.40, 0.48, 0.22);
                }
                if name.ends_with("_Gaiter")
                    && side
                        == if name.starts_with('R') {
                            "right"
                        } else {
                            "left"
                        }
                {
                    f.stripes(&mut ink, 0.22, 0.35, 0.55, 0.23, 4);
                    f.rect(&mut signal, 0.21, 0.67, 0.54, 0.042, 255);
                }
                if name == "Tail" && side == "back" {
                    f.text(&mut ink, "M-01", 0.32, 0.38, 0.36, 0.24);
                }
                if name == "Chin" && side == "front" {
                    f.rect(&mut signal, 0.25, 0.51, 0.50, 0.08, 255);
                }
                // Sparse chips and directional scratches near the rolled edges.
                if f.2 < 36. || f.3 < 36. {
                    continue;
                }
                for _ in 0..(f.2 + f.3) as usize / 7 {
                    let edge = rng(&mut seed) * 0.085 + 0.02;
                    let u = 0.04 + 0.88 * rng(&mut seed);
                    let (a, b) = match (4. * rng(&mut seed)) as usize {
                        0 => (edge, u),
                        1 => (1. - edge, u),
                        2 => (u, edge),
                        _ => (u, 1. - edge),
                    };
                    let l = rng(&mut seed).powi(4) * 0.035;
                    let slope = rng(&mut seed) - 0.5;
                    for j in 0..16 {
                        let t = j as f32 / 16.;
                        f.rect(
                            &mut scuff,
                            a + t * l,
                            b + t * l * slope,
                            0.0015,
                            0.002 + rng(&mut seed) * 0.003,
                            (65. + rng(&mut seed) * 190.) as u8,
                        );
                    }
                }
                for _ in 0..(f.2 * f.3 / 185.) as usize {
                    let u = 0.02 + 0.95 * rng(&mut seed);
                    let v = 0.04 + 0.94 * rng(&mut seed).sqrt();
                    f.rect(
                        &mut dust,
                        u,
                        v,
                        0.0025,
                        0.003,
                        (v * 225. * rng(&mut seed)) as u8,
                    );
                }
            }
        }
        for (suffix, plate) in [
            ("ink", ink),
            ("stripe", signal),
            ("scuff", scuff),
            ("dust", dust),
        ] {
            plate.save(dir, &format!("{slot}-{suffix}"));
        }
    }
}
