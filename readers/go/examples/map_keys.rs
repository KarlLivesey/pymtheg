// SPDX-License-Identifier: MIT
//! For scripts/sweep/coverage-source.mjs: reads a Go file and prints each
//! name that is a key in a map literal, and where it starts in UTF-16 units.

use std::io::Read;

use go_reader::facts::json::Places;
use go_reader::names::{Class, Names};
use go_reader::parser::{File, parse};
use go_reader::tree::{Id, Role, Shape};

fn main() {
    let mut source = String::new();
    std::io::stdin()
        .read_to_string(&mut source)
        .expect("a file in UTF-8");
    if let Ok(file) = parse(&source) {
        visit(&file, &Places::new(&source), file.root);
    }
}

fn visit(file: &File, places: &Places, node: Id) {
    let tree = &file.tree;
    let of_map = tree
        .child(node, Role::Type)
        .is_some_and(|type_| tree.shape(type_) == Shape::MapType);
    if tree.shape(node) == Shape::CompositeLiteral && of_map {
        let body = tree.child(node, Role::Body);
        for element in body.into_iter().flat_map(|body| tree.children(body)) {
            let key = tree.child(element, Role::Key);
            let written = key.and_then(|key| tree.children(key).next());
            let key = written.map(|key| tree.node(key));
            // `true`, `false`, `nil` and `iota` name nothing a package declares.
            if let Some(key) = key.filter(|key| key.shape == Shape::Identifier)
                && let Some(name) = key.name.filter(|name| Names::class(*name) != Class::Value)
            {
                println!("{}\t{}", file.names.text(name), places.of(key.start));
            }
        }
    }
    for child in tree.children(node) {
        visit(file, places, child);
    }
}
