// SPDX-License-Identifier: MIT
use proc_macro::{Delimiter, Group, Ident, TokenStream, TokenTree};

fn edit_body(item: TokenStream, edit: impl FnOnce(Group) -> Group) -> TokenStream {
    let mut tokens: Vec<_> = item.into_iter().collect();
    let Some(TokenTree::Group(body)) = tokens.pop() else {
        panic!("fixture expects a function body");
    };
    assert_eq!(body.delimiter(), Delimiter::Brace);
    tokens.push(TokenTree::Group(edit(body)));
    tokens.into_iter().collect()
}

fn replace_body(body: &Group, tokens: TokenStream) -> Group {
    let mut replacement = Group::new(Delimiter::Brace, tokens);
    replacement.set_span(body.span());
    replacement
}

fn bind(body: &Group, module: &str) -> Group {
    let mut tokens: TokenStream = format!("use crate::{module}::chosen;").parse().unwrap();
    tokens.extend(body.stream());
    replace_body(body, tokens)
}

#[proc_macro_attribute]
pub fn keep(_: TokenStream, item: TokenStream) -> TokenStream {
    item
}

#[proc_macro_attribute]
pub fn erase(_: TokenStream, item: TokenStream) -> TokenStream {
    edit_body(item, |body| replace_body(&body, "0".parse().unwrap()))
}

#[proc_macro_attribute]
pub fn rename(_: TokenStream, item: TokenStream) -> TokenStream {
    edit_body(item, |body| {
        let tokens = body.stream().into_iter().map(|token| match token {
            TokenTree::Ident(ident) if ident.to_string() == "chosen" => {
                TokenTree::Ident(Ident::new("replacement", ident.span()))
            }
            _ => token,
        });
        replace_body(&body, tokens.collect())
    })
}

#[proc_macro_attribute]
pub fn rebind(_: TokenStream, item: TokenStream) -> TokenStream {
    edit_body(item, |body| bind(&body, "right"))
}

#[proc_macro_attribute]
pub fn duplicate(_: TokenStream, item: TokenStream) -> TokenStream {
    edit_body(item, |body| {
        let mut tokens = TokenStream::from(TokenTree::Group(bind(&body, "left")));
        tokens.extend("+".parse::<TokenStream>().unwrap());
        tokens.extend([TokenTree::Group(bind(&body, "right"))]);
        // Put both blocks inside parens so the first remains an expression.
        let tokens = TokenStream::from(TokenTree::Group(Group::new(Delimiter::Parenthesis, tokens)));
        replace_body(&body, tokens)
    })
}

#[proc_macro_derive(Receipt, attributes(receipt_helper))]
pub fn receipt(_: TokenStream) -> TokenStream {
    TokenStream::new()
}
