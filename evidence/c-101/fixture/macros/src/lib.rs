// SPDX-License-Identifier: MIT
use proc_macro::TokenStream;

/// Returns the item unchanged.
#[proc_macro_attribute]
pub fn keep(_: TokenStream, item: TokenStream) -> TokenStream {
    item
}

/// Emits the item under the builtin test attribute.
#[proc_macro_attribute]
pub fn wrap_test(_: TokenStream, item: TokenStream) -> TokenStream {
    let mut out: TokenStream = "#[::core::prelude::v1::test]".parse().unwrap();
    out.extend(item);
    out
}

/// Returns its input tokens unchanged.
#[proc_macro]
pub fn passthrough(input: TokenStream) -> TokenStream {
    input
}
