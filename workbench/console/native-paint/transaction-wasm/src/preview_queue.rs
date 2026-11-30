//! Schedule request IDs while the host owns the compositor, timers and payloads.

use std::{cell::Cell, collections::VecDeque};

const MAX_ID: u64 = (1 << 53) - 1;

thread_local! {
    static GENERATION: Cell<u64> = const { Cell::new(0) };
}

struct Active {
    id: u64,
    attached: bool,
}

struct Waiting {
    id: u64,
    priority: f64,
}

pub struct Queue {
    waiting: VecDeque<Waiting>,
    active: Option<Active>,
    limit: f64,
    sequence: u64,
    generation: u64,
}

#[repr(u8)]
enum Removal {
    Missing = 0,
    Waiting = 1,
    Detached = 2,
    Terminate = 3,
}

impl Queue {
    fn pending(&self) -> usize {
        self.waiting.len() + usize::from(self.active.as_ref().is_some_and(|task| task.attached))
    }

    fn remove(&mut self, id: u64, terminate_active: bool) -> Removal {
        if let Some(active) = self.active.as_mut().filter(|task| task.id == id) {
            if terminate_active {
                return Removal::Terminate;
            }
            if active.attached {
                active.attached = false;
                return Removal::Detached;
            }
            return Removal::Missing;
        }
        if let Some(index) = self.waiting.iter().position(|waiting| waiting.id == id) {
            self.waiting.remove(index);
            return Removal::Waiting;
        }
        Removal::Missing
    }
}

#[no_mangle]
pub extern "C" fn preview_queue_create(limit: f64, sequence: f64) -> *mut Queue {
    let generation = GENERATION.with(|generation| {
        let next = generation.get() + 1;
        generation.set(next);
        next
    });
    Box::into_raw(Box::new(Queue {
        waiting: VecDeque::new(),
        active: None,
        limit,
        sequence: sequence as u64,
        generation,
    }))
}

/// # Safety
/// The pointer comes from preview_queue_create and is dropped only once.
#[no_mangle]
pub unsafe extern "C" fn preview_queue_drop(queue: *mut Queue) {
    drop(unsafe { Box::from_raw(queue) });
}

#[no_mangle]
pub extern "C" fn preview_queue_pending(queue: &Queue) -> usize {
    queue.pending()
}

#[no_mangle]
pub extern "C" fn preview_queue_generation(queue: &Queue) -> f64 {
    queue.generation as f64
}

#[no_mangle]
pub extern "C" fn preview_queue_ready(queue: &Queue) -> bool {
    queue.active.is_none() && !queue.waiting.is_empty()
}

#[no_mangle]
pub extern "C" fn preview_queue_submit(queue: &mut Queue, priority: f64) -> f64 {
    if queue.pending() as f64 >= queue.limit || queue.sequence >= MAX_ID {
        return 0.0;
    }
    queue.sequence += 1;
    let index = queue
        .waiting
        .iter()
        .position(|waiting| waiting.priority < priority)
        .unwrap_or(queue.waiting.len());
    queue.waiting.insert(
        index,
        Waiting {
            id: queue.sequence,
            priority,
        },
    );
    queue.sequence as f64
}

#[no_mangle]
pub extern "C" fn preview_queue_take(queue: &mut Queue) -> f64 {
    if queue.active.is_some() {
        return 0.0;
    }
    let Some(Waiting { id, .. }) = queue.waiting.pop_front() else {
        return 0.0;
    };
    queue.active = Some(Active { id, attached: true });
    id as f64
}

#[no_mangle]
pub extern "C" fn preview_queue_discard_waiting(queue: &mut Queue) -> f64 {
    queue.waiting.pop_front().map_or(0.0, |task| task.id as f64)
}

#[no_mangle]
pub extern "C" fn preview_queue_complete(queue: &mut Queue, generation: f64, id: f64) -> bool {
    if generation != queue.generation as f64
        || !queue
            .active
            .as_ref()
            .is_some_and(|task| id == task.id as f64)
    {
        return false;
    }
    queue.active = None;
    true
}

#[no_mangle]
pub extern "C" fn preview_queue_remove(queue: &mut Queue, id: f64, terminate_active: bool) -> u8 {
    queue.remove(id as u64, terminate_active) as u8
}
