//! Thin WebAssembly wrapper. The phone writes JSON into memory from `alloc`,
//! calls `call`, then reads and `free`s the JSON it returns.

#![cfg(target_arch = "wasm32")]

#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()) as *mut u8
}

/// # Safety
/// `ptr` and `len` must come from `alloc` or `call`, and be freed only once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn free(ptr: *mut u8, len: usize) {
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)) });
}

/// Returns the output's address in the high 32 bits and its length in the low.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn call(ptr: *const u8, len: usize) -> u64 {
    let out = storehouse_rules::call_json(unsafe { std::slice::from_raw_parts(ptr, len) }).into_boxed_slice();
    let len = out.len() as u64;
    ((Box::into_raw(out) as *mut u8 as usize as u64) << 32) | len
}
