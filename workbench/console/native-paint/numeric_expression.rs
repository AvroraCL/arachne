//! Bounded arithmetic shared by numeric fields and animation drivers.
//! Drivers compile once per clip batch. No script evaluation.
#[derive(Default)]
pub(crate) struct Program(Vec<Op>);

enum Op {
    Number(f64),
    X,
    Frame,
    Time,
    Sin,
    Cos,
    Abs,
    Add,
    Sub,
    Mul,
    Div,
    Neg,
}
struct Parser<'a> {
    bytes: &'a [u8],
    ops: Vec<Op>,
    distance: bool,
}
impl Program {
    pub(crate) fn compile(s: &str) -> Option<Self> {
        Self::parse(s, false)
    }

    pub(crate) fn parse(s: &str, distance: bool) -> Option<Self> {
        if s.len() > 160 || !s.is_ascii() {
            return None;
        }
        let mut p = Parser {
            bytes: s.as_bytes(),
            ops: vec![],
            distance,
        };
        p.expr(0, 0)?;
        p.ws();
        p.bytes.is_empty().then_some(Self(p.ops))
    }
}

impl Parser<'_> {
    fn ws(&mut self) {
        while self.bytes.first().is_some_and(u8::is_ascii_whitespace) {
            self.bytes = &self.bytes[1..]
        }
    }
    fn take(&mut self, t: &[u8]) -> bool {
        self.ws();
        if let Some(left) = self.bytes.strip_prefix(t) {
            self.bytes = left;
            true
        } else {
            false
        }
    }
    fn expr(&mut self, min: u8, depth: u8) -> Option<()> {
        if depth > 24 {
            return None;
        }
        if self.take(b"-") {
            self.expr(3, depth + 1)?;
            self.ops.push(Op::Neg)
        } else if self.take(b"+") {
            self.expr(3, depth + 1)?;
        } else if self.take(b"(") {
            self.expr(0, depth + 1)?;
            self.take(b")").then_some(())?;
        } else if self.take(b"x") {
            self.ops.push(Op::X)
        } else if self.take(b"frame") {
            self.ops.push(Op::Frame)
        } else if self.take(b"time") {
            self.ops.push(Op::Time)
        } else if self.take(b"pi") {
            self.ops.push(Op::Number(std::f64::consts::PI))
        } else if self.bytes.first().is_some_and(|c| c.is_ascii_alphabetic()) {
            let op = if self.take(b"sin") {
                Op::Sin
            } else if self.take(b"cos") {
                Op::Cos
            } else if self.take(b"abs") {
                Op::Abs
            } else {
                return None;
            };
            self.take(b"(").then_some(())?;
            self.expr(0, depth + 1)?;
            self.take(b")").then_some(())?;
            self.ops.push(op);
        } else {
            let mut n = self
                .bytes
                .iter()
                .take_while(|c| c.is_ascii_digit() || **c == b'.')
                .count();
            if matches!(self.bytes.get(n), Some(b'e' | b'E')) {
                n += 1;
                if matches!(self.bytes.get(n), Some(b'+' | b'-')) {
                    n += 1;
                }
                n += self.bytes[n..]
                    .iter()
                    .take_while(|c| c.is_ascii_digit())
                    .count();
            }
            let v = std::str::from_utf8(&self.bytes[..n]).ok()?.parse().ok()?;
            self.bytes = &self.bytes[n..];
            self.ops.push(Op::Number(v))
        }
        // Only mesh distances take metric suffixes. Plain values stay in mm.
        if self.distance {
            let scale = if self.take(b"mm") {
                Some(1.)
            } else if self.take(b"cm") {
                Some(10.)
            } else if self.take(b"m") {
                Some(1000.)
            } else {
                None
            };
            if let Some(scale) = scale {
                self.ops.extend([Op::Number(scale), Op::Mul]);
            }
        }
        loop {
            self.ws();
            let (prec, op) = match self.bytes.first() {
                Some(b'+') => (1, Op::Add),
                Some(b'-') => (1, Op::Sub),
                Some(b'*') => (2, Op::Mul),
                Some(b'/') => (2, Op::Div),
                _ => break,
            };
            if prec < min {
                break;
            }
            self.bytes = &self.bytes[1..];
            self.expr(prec + 1, depth + 1)?;
            self.ops.push(op);
        }
        Some(())
    }
}
impl Program {
    pub(crate) fn eval(&self, x: f64, frame: f64, time: f64) -> Option<f64> {
        let mut stack: Vec<f64> = vec![];
        for op in &self.0 {
            let n = match op {
                Op::Number(n) => *n,
                Op::X => x,
                Op::Frame => frame,
                Op::Time => time,
                Op::Sin => stack.pop()?.sin(),
                Op::Cos => stack.pop()?.cos(),
                Op::Abs => stack.pop()?.abs(),
                Op::Neg => -stack.pop()?,
                _ => {
                    let b = stack.pop()?;
                    let a = stack.pop()?;
                    match op {
                        Op::Add => a + b,
                        Op::Sub => a - b,
                        Op::Mul => a * b,
                        _ => a / b,
                    }
                }
            };
            if !n.is_finite() {
                return None;
            }
            stack.push(n);
        }
        stack.pop()
    }
}
