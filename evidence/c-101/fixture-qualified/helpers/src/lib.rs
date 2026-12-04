// SPDX-License-Identifier: MIT
pub fn shared() -> u32 { 11 }

#[helpers_macros::keep]
pub fn kept() -> u32 { 12 }
