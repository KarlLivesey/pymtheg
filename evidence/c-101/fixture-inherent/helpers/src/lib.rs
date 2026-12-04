// SPDX-License-Identifier: MIT
pub struct Helper;

impl Helper {
    pub fn build() -> u32 { 11 }
}

#[helpers_macros::keep]
impl Helper {
    pub fn kept() -> u32 { 12 }
}
