//! One independently instantiated WASM module per channel. JS copies the
//! model into staging once, then reuses the fixed block for every callback.
use super::{Error, NamAmp, MAX_BYTES, MAX_FRAMES};
use std::cell::RefCell;

thread_local! {
    static MODEL: RefCell<Option<NamAmp>> = const { RefCell::new(None) };
    static FILE: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static BLOCK: RefCell<[f32; MAX_FRAMES]> = const { RefCell::new([0.0; MAX_FRAMES]) };
}

#[no_mangle]
pub extern "C" fn nam_reserve(len: usize) -> *mut u8 {
    if !(1..=MAX_BYTES).contains(&len) {
        return std::ptr::null_mut();
    }
    FILE.with_borrow_mut(|data| {
        data.resize(len, 0);
        data.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn nam_load(rate: u32) -> u32 {
    let bytes = FILE.take();
    match NamAmp::new(&bytes, rate) {
        Ok(amp) => {
            MODEL.set(Some(amp));
            0
        }
        Err(e) => e as u32,
    }
}

#[no_mangle]
pub extern "C" fn nam_buffer() -> *mut f32 {
    BLOCK.with_borrow_mut(|buf| buf.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn nam_process(len: usize) -> u32 {
    MODEL.with_borrow_mut(|slot| {
        let Some(amp) = slot else {
            return Error::Unloaded as u32;
        };
        BLOCK.with_borrow_mut(|buf| {
            let Some(block) = buf.get_mut(..len) else {
                return Error::Block as u32;
            };
            amp.process(block).map_or_else(|e| e as u32, |()| 0)
        })
    })
}

#[no_mangle]
pub extern "C" fn nam_reset() {
    MODEL.with_borrow_mut(|slot| {
        if let Some(amp) = slot {
            amp.reset();
        }
    });
}
