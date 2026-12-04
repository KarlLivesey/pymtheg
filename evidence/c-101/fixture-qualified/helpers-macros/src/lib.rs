// SPDX-License-Identifier: MIT
use proc_macro::TokenStream;

/// Returns the item unchanged, so its identifier keeps the written span.
#[proc_macro_attribute]
pub fn keep(_: TokenStream, item: TokenStream) -> TokenStream {
    item
}
