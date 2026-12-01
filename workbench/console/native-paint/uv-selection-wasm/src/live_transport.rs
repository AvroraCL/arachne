//! Request ordering for interactive and full-resolution preview lanes.

#[derive(Clone, Copy, Default)]
struct Request {
    id: u32,
    group: u32,
}

#[derive(Default)]
pub(super) struct Transport {
    serial: u32,
    pending: Request,
    fast: Request,
    detail: Request,
}

fn pair(first: u32, second: u32) -> u64 {
    u64::from(first) | (u64::from(second) << 32)
}

impl Transport {
    pub(super) fn next(&mut self) -> u32 {
        self.serial = self.serial.wrapping_add(1).max(1);
        self.serial
    }

    pub(super) fn slot(&self, slot: u32) -> u32 {
        match slot {
            0 => self.fast.id,
            1 => self.pending.id,
            2 => self.detail.id,
            _ => 0,
        }
    }

    pub(super) fn submit(&mut self, group: u32, detail: bool) -> u64 {
        let request = Request {
            id: self.next(),
            group,
        };
        if detail {
            self.detail = request;
            pair(request.id, 0)
        } else {
            let displaced = std::mem::replace(&mut self.pending, request);
            pair(request.id, displaced.id)
        }
    }

    pub(super) fn take_fast(&mut self) -> u32 {
        if self.fast.id != 0 {
            return 0;
        }
        self.fast = std::mem::take(&mut self.pending);
        self.fast.id
    }

    pub(super) fn finish(&mut self, id: u32) {
        if self.fast.id == id {
            self.fast = Request::default();
        }
        if self.detail.id == id {
            self.detail = Request::default();
        }
    }

    pub(super) fn drop_pending(&mut self) -> u32 {
        std::mem::take(&mut self.pending).id
    }

    pub(super) fn retire_fast(&mut self, group: u32) -> u64 {
        let fast = if group == 0 || self.fast.group == group {
            self.fast.id
        } else {
            0
        };
        let pending = if group == 0 || self.pending.group == group {
            self.drop_pending()
        } else {
            0
        };
        // A cancelled request still occupies the lane until its promise settles.
        pair(fast, pending)
    }
}
