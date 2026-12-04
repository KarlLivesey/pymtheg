// SPDX-License-Identifier: MIT
//! C-101 evidence driver for rustc 1.98.1 (48a229cea).
//!
//! Used as `RUSTC_WORKSPACE_WRAPPER`. For the one crate compilation named by
//! `C101_CRATE` that is a `--test` build, it records compiler facts after
//! analysis: the expansion that defined each body owner and that
//! expansion's parents, every local expansion with its macro definition and
//! call site, each direct path call with its type-checked resolution and
//! per-segment resolutions, type-relative calls, every path segment in a
//! body by source range, and the compiler's source-file hashes. Library
//! compilations of the crates named by `C101_DEFINITIONS` record each body
//! owner's defining expansions. Every other compilation runs unchanged.
//! The facts come from unstable internal compiler interfaces and are only
//! meaningful for the exact compiler build named above.
#![feature(rustc_private)]

extern crate rustc_driver;
extern crate rustc_hir;
extern crate rustc_interface;
extern crate rustc_middle;
extern crate rustc_span;

use rustc_driver::{Callbacks, Compilation};
use rustc_hir::def::{DefKind, Res};
use rustc_hir::def_id::{DefId, LocalDefId};
use rustc_hir::intravisit::{self, Visitor};
use rustc_hir::{Expr, ExprKind, HirId, Node, QPath};
use rustc_middle::ty::{self, TyCtxt};
use rustc_span::hygiene::{ExpnId, ExpnKind, LocalExpnId, SyntaxContext, walk_chain};
use rustc_span::{FileName, Span};
use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;

fn esc(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

struct Facts<'tcx> {
    tcx: TyCtxt<'tcx>,
}

impl<'tcx> Facts<'tcx> {
    fn file_name(&self, name: &FileName) -> String {
        match name {
            FileName::Real(real) => real
                .local_path()
                .map(|p| p.display().to_string())
                .unwrap_or_else(|| format!("{name:?}")),
            other => format!("{other:?}"),
        }
    }

    /// File and byte offsets of a span, or None for spans not in a real file.
    fn place(&self, span: Span) -> Option<(String, u32, u32)> {
        let sm = self.tcx.sess.source_map();
        let lo = sm.lookup_byte_offset(span.lo());
        let hi = sm.lookup_byte_offset(span.hi());
        if !std::sync::Arc::ptr_eq(&lo.sf, &hi.sf) {
            return None;
        }
        match &lo.sf.name {
            FileName::Real(_) => Some((self.file_name(&lo.sf.name), lo.pos.0, hi.pos.0)),
            _ => None,
        }
    }

    fn place_json(&self, span: Span) -> String {
        match self.place(span) {
            Some((file, lo, hi)) => format!(
                "{{\"file\":{},\"lo\":{},\"hi\":{},\"root\":{}}}",
                esc(&file),
                lo,
                hi,
                span.ctxt().is_root()
            ),
            None => format!("{{\"file\":null,\"root\":{}}}", span.ctxt().is_root()),
        }
    }

    fn def_json(&self, def_id: DefId) -> String {
        format!(
            "{{\"crate\":{},\"path\":{},\"kind\":{}}}",
            esc(self.tcx.crate_name(def_id.krate).as_str()),
            esc(&self.tcx.def_path(def_id).to_string_no_crate_verbose()),
            esc(&format!("{:?}", self.tcx.def_kind(def_id)))
        )
    }

    fn res_json(&self, res: Res) -> String {
        match res {
            Res::Def(kind, def_id) => format!(
                "{{\"kind\":{},\"def\":{}}}",
                esc(&format!("{kind:?}")),
                self.def_json(def_id)
            ),
            other => format!("{{\"kind\":{}}}", esc(&format!("{other:?}"))),
        }
    }

    fn expn_json(&self, expn: ExpnId) -> String {
        let data = expn.expn_data();
        let kind = match data.kind {
            ExpnKind::Root => "Root".to_string(),
            ExpnKind::Macro(kind, name) => format!("Macro({kind:?}, {name})"),
            ExpnKind::AstPass(pass) => format!("AstPass({pass:?})"),
            ExpnKind::Desugaring(d) => format!("Desugaring({d:?})"),
        };
        let walked = walk_chain(data.call_site, SyntaxContext::root());
        format!(
            "{{\"id\":{},\"kind\":{},\"macro\":{},\"callSite\":{},\"rootCallSite\":{}}}",
            esc(&format!("{expn:?}")),
            esc(&kind),
            data.macro_def_id
                .map(|d| self.def_json(d))
                .unwrap_or_else(|| "null".into()),
            self.place_json(data.call_site),
            self.place_json(walked)
        )
    }

    /// The expansion that defined an item, then each parent up to the root.
    fn definition_chain(&self, def_id: DefId) -> Vec<ExpnId> {
        let mut chain = Vec::new();
        let mut expn = self.tcx.expn_that_defined(def_id);
        while expn != ExpnId::root() && chain.len() < 64 {
            chain.push(expn);
            expn = expn.expn_data().parent;
        }
        chain
    }
}

/// Collects every path segment and direct call in one body.
struct BodyVisitor<'a, 'tcx> {
    facts: &'a Facts<'tcx>,
    owner: LocalDefId,
    typeck: &'tcx rustc_middle::ty::TypeckResults<'tcx>,
    segments: &'a mut HashMap<(String, u32, u32), Vec<String>>,
    calls: &'a mut Vec<String>,
    /// Every path segment visit, including method and type-relative ones.
    uses: &'a mut HashMap<(String, u32, u32), u32>,
    relative: &'a mut Vec<String>,
}

impl<'a, 'tcx> Visitor<'tcx> for BodyVisitor<'a, 'tcx> {
    fn visit_path(&mut self, path: &rustc_hir::Path<'tcx>, _id: HirId) {
        for segment in path.segments {
            if let Some(key) = self.facts.place(segment.ident.span) {
                self.segments
                    .entry(key)
                    .or_default()
                    .push(segment.ident.name.to_string());
            }
        }
        intravisit::walk_path(self, path);
    }

    fn visit_path_segment(&mut self, segment: &'tcx rustc_hir::PathSegment<'tcx>) {
        if let Some(key) = self.facts.place(segment.ident.span) {
            *self.uses.entry(key).or_default() += 1;
        }
        intravisit::walk_path_segment(self, segment);
    }

    fn visit_expr(&mut self, expr: &'tcx Expr<'tcx>) {
        if let ExprKind::Call(callee, _) = expr.kind
            && let ExprKind::Path(ref qpath) = callee.kind
        {
            self.record_call(expr, callee, qpath);
        }
        intravisit::walk_expr(self, expr);
    }
}

impl<'a, 'tcx> BodyVisitor<'a, 'tcx> {
    fn record_call(
        &mut self,
        call: &'tcx Expr<'tcx>,
        callee: &'tcx Expr<'tcx>,
        qpath: &QPath<'tcx>,
    ) {
        let tcx = self.facts.tcx;
        let QPath::Resolved(qself, path) = qpath else {
            if let QPath::TypeRelative(ty, segment) = qpath {
                self.record_relative(call, callee, ty, segment);
            }
            return;
        };
        let Some(last) = path.segments.last() else {
            return;
        };
        let res = self.typeck.qpath_res(qpath, callee.hir_id);
        let target = match res {
            Res::Def(kind, def_id) => Some((kind, def_id)),
            _ => None,
        };
        let sm = tcx.sess.source_map();
        let snippet = sm.span_to_snippet(last.ident.span).ok();
        let marked = self.marked(call);
        let target_json = match target {
            Some((kind, def_id)) => {
                let ident = tcx.def_ident_span(def_id);
                let chain = if def_id.is_local() {
                    self.facts.definition_chain(def_id)
                } else {
                    Vec::new()
                };
                format!(
                    "{{\"res\":{},\"def\":{},\"local\":{},\"ident\":{},\"definitionChain\":[{}]}}",
                    esc(&format!("{kind:?}")),
                    self.facts.def_json(def_id),
                    def_id.is_local(),
                    ident
                        .map(|s| self.facts.place_json(s))
                        .unwrap_or_else(|| "null".into()),
                    chain
                        .iter()
                        .map(|e| self.facts.expn_json(*e))
                        .collect::<Vec<_>>()
                        .join(",")
                )
            }
            None => format!("{{\"res\":{}}}", esc(&format!("{res:?}"))),
        };
        // Each written segment with the compiler's resolution for it.
        let segments = path
            .segments
            .iter()
            .map(|segment| {
                format!(
                    "{{\"name\":{},\"span\":{},\"res\":{}}}",
                    esc(segment.ident.name.as_str()),
                    self.facts.place_json(segment.ident.span),
                    self.facts.res_json(segment.res)
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        self.calls.push(format!(
            "{{\"owner\":{},\"qself\":{},\"segments\":{},\"name\":{},\"snippet\":{},\"token\":{},\"call\":{},\"markedAncestors\":[{}],\"target\":{},\"path\":{},\"pathSegments\":[{}]}}",
            esc(&tcx.def_path(self.owner.to_def_id()).to_string_no_crate_verbose()),
            qself.is_some(),
            path.segments.len(),
            esc(last.ident.name.as_str()),
            snippet.map(|s| esc(&s)).unwrap_or_else(|| "null".into()),
            self.facts.place_json(last.ident.span),
            self.facts.place_json(call.span),
            marked
                .iter()
                .map(|e| esc(&format!("{e:?}")))
                .collect::<Vec<_>>()
                .join(","),
            target_json,
            self.facts.place_json(callee.span),
            segments
        ));
    }

    /// Ancestors from the call to its body owner whose spans are marked by
    /// an expansion.
    fn marked(&self, call: &'tcx Expr<'tcx>) -> Vec<ExpnId> {
        let tcx = self.facts.tcx;
        let mut marked = Vec::new();
        for (id, node) in tcx.hir_parent_iter(call.hir_id) {
            let span = tcx.hir_span(id);
            if span.from_expansion() {
                marked.push(span.ctxt().outer_expn());
            }
            if matches!(node, Node::Item(_) | Node::ImplItem(_) | Node::TraitItem(_)) {
                break;
            }
        }
        marked.sort_by_key(|e| format!("{e:?}"));
        marked.dedup();
        marked
    }

    /// A `Type::name(..)` call: type checking chooses an associated item.
    fn record_relative(
        &mut self,
        call: &'tcx Expr<'tcx>,
        callee: &'tcx Expr<'tcx>,
        ty: &'tcx rustc_hir::Ty<'tcx>,
        segment: &'tcx rustc_hir::PathSegment<'tcx>,
    ) {
        let tcx = self.facts.tcx;
        let chosen = self
            .typeck
            .type_dependent_def(callee.hir_id)
            .map(|(kind, def_id)| {
                // The associated item's container: a trait, an inherent impl
                // or a trait impl. For an impl, its trait status, generic
                // parameter count and self type.
                let item = tcx.opt_associated_item(def_id);
                let container = item
                    .map(|item| match item.container {
                        ty::AssocContainer::Trait => "trait",
                        ty::AssocContainer::InherentImpl => "inherent-impl",
                        ty::AssocContainer::TraitImpl(_) => "trait-impl",
                    })
                    .unwrap_or("none");
                let parent = tcx.parent(def_id);
                let implementation = if matches!(tcx.def_kind(parent), DefKind::Impl { .. }) {
                    format!(
                        "{{\"def\":{},\"generics\":{},\"selfTy\":{},\"definitionChain\":[{}]}}",
                        self.facts.def_json(parent),
                        tcx.generics_of(parent).count(),
                        esc(&tcx.type_of(parent).instantiate_identity().skip_normalization().to_string()),
                        if parent.is_local() {
                            self.facts
                                .definition_chain(parent)
                                .iter()
                                .map(|e| self.facts.expn_json(*e))
                                .collect::<Vec<_>>()
                                .join(",")
                        } else {
                            String::new()
                        }
                    )
                } else {
                    "null".into()
                };
                let chain = if def_id.is_local() {
                    self.facts.definition_chain(def_id)
                } else {
                    Vec::new()
                };
                format!(
                    "{{\"res\":{},\"def\":{},\"container\":{},\"impl\":{},\"local\":{},\"ident\":{},\"generics\":{},\"definitionChain\":[{}]}}",
                    esc(&format!("{kind:?}")),
                    self.facts.def_json(def_id),
                    esc(container),
                    implementation,
                    def_id.is_local(),
                    tcx.def_ident_span(def_id)
                        .map(|s| self.facts.place_json(s))
                        .unwrap_or_else(|| "null".into()),
                    tcx.generics_of(def_id).count(),
                    chain
                        .iter()
                        .map(|e| self.facts.expn_json(*e))
                        .collect::<Vec<_>>()
                        .join(",")
                )
            })
            .unwrap_or_else(|| "null".into());
        // The written self type: a resolved path with its segments, or
        // another type form.
        let qself = match ty.kind {
            rustc_hir::TyKind::Path(QPath::Resolved(None, path)) => format!(
                "{{\"kind\":\"path\",\"span\":{},\"res\":{},\"segments\":[{}]}}",
                self.facts.place_json(ty.span),
                self.facts.res_json(path.res),
                path.segments
                    .iter()
                    .map(|segment| format!(
                        "{{\"name\":{},\"span\":{},\"res\":{},\"args\":{}}}",
                        esc(segment.ident.name.as_str()),
                        self.facts.place_json(segment.ident.span),
                        self.facts.res_json(segment.res),
                        segment.args.is_some()
                    ))
                    .collect::<Vec<_>>()
                    .join(",")
            ),
            _ => format!(
                "{{\"kind\":\"other\",\"span\":{}}}",
                self.facts.place_json(ty.span)
            ),
        };
        let marked = self.marked(call);
        self.relative.push(format!(
            "{{\"owner\":{},\"name\":{},\"token\":{},\"path\":{},\"markedAncestors\":[{}],\"target\":{},\"qself\":{},\"segmentArgs\":{}}}",
            esc(&tcx.def_path(self.owner.to_def_id()).to_string_no_crate_verbose()),
            esc(segment.ident.name.as_str()),
            self.facts.place_json(segment.ident.span),
            self.facts.place_json(callee.span),
            marked
                .iter()
                .map(|e| esc(&format!("{e:?}")))
                .collect::<Vec<_>>()
                .join(","),
            chosen,
            qself,
            segment.args.is_some()
        ));
    }
}

fn collect(tcx: TyCtxt<'_>) -> String {
    let facts = Facts { tcx };
    let mut segments: HashMap<(String, u32, u32), Vec<String>> = HashMap::new();
    let mut owners = Vec::new();
    let mut fn_calls: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut uses: HashMap<(String, u32, u32), u32> = HashMap::new();
    let mut relative: Vec<String> = Vec::new();
    for owner in tcx.hir_body_owners() {
        let kind = tcx.def_kind(owner);
        let body = tcx.hir_body_owned_by(owner);
        let typeck = tcx.typeck(owner);
        let mut calls = Vec::new();
        let mut visitor = BodyVisitor {
            facts: &facts,
            owner,
            typeck,
            segments: &mut segments,
            calls: &mut calls,
            uses: &mut uses,
            relative: &mut relative,
        };
        visitor.visit_body(body);
        let path = tcx.def_path(owner.to_def_id()).to_string_no_crate_verbose();
        let chain = facts.definition_chain(owner.to_def_id());
        owners.push(format!(
            "{{\"owner\":{},\"kind\":{},\"span\":{},\"definitionChain\":[{}],\"calls\":{}}}",
            esc(&path),
            esc(&format!("{kind:?}")),
            facts.place_json(tcx.def_span(owner)),
            chain
                .iter()
                .map(|e| facts.expn_json(*e))
                .collect::<Vec<_>>()
                .join(","),
            calls.len()
        ));
        fn_calls.entry(path).or_default().extend(calls);
    }
    // Every local expansion, bounded by the hygiene table's own count.
    let table = rustc_span::hygiene::debug_hygiene_data(false);
    let mut count = 0u32;
    for line in table.lines() {
        if let Some(rest) = line.strip_prefix("crate0::{{expn")
            && let Some(n) = rest.split("}}").next()
            && let Ok(n) = n.parse::<u32>()
        {
            count = count.max(n + 1);
        }
    }
    let mut expansions = Vec::new();
    for i in 1..count {
        let expn = LocalExpnId::from_u32(i).to_expn_id();
        expansions.push(facts.expn_json(expn));
    }
    let mut files = Vec::new();
    for sf in tcx.sess.source_map().files().iter() {
        if let FileName::Real(_) = sf.name {
            files.push(format!(
                "{{\"file\":{},\"hash\":{}}}",
                esc(&facts.file_name(&sf.name)),
                esc(&format!("{:?}", sf.src_hash))
            ));
        }
    }
    // Every path segment in a body, keyed by its exact source range. Only
    // files named relative to the build's working directory are emitted.
    let mut seg = Vec::new();
    let mut keys: Vec<_> = segments
        .keys()
        .filter(|(file, _, _)| !file.starts_with('/'))
        .collect();
    keys.sort();
    for key in keys {
        let (file, lo, hi) = key;
        seg.push(format!(
            "[{},{},{},[{}]]",
            esc(file),
            lo,
            hi,
            segments[key]
                .iter()
                .map(|n| esc(n))
                .collect::<Vec<_>>()
                .join(",")
        ));
    }
    let calls: Vec<String> = fn_calls.into_values().flatten().collect();
    let mut use_keys: Vec<_> = uses
        .iter()
        .filter(|((file, _, _), _)| !file.starts_with('/'))
        .collect();
    use_keys.sort();
    let use_list = use_keys
        .iter()
        .map(|((file, lo, hi), n)| format!("[{},{},{},{}]", esc(file), lo, hi, n))
        .collect::<Vec<_>>()
        .join(",");
    format!(
        "{{\"compiler\":{},\"crate\":{},\"test\":{},\"files\":[{}],\"expansions\":[{}],\"owners\":[{}],\"calls\":[{}],\"segments\":[{}],\"typeRelativeCalls\":[{}],\"segmentUses\":[{}]}}\n",
        esc(rustc_interface::util::rustc_version_str().unwrap_or("unknown")),
        esc(tcx.crate_name(rustc_hir::def_id::LOCAL_CRATE).as_str()),
        tcx.sess.is_test_crate(),
        files.join(","),
        expansions.join(","),
        owners.join(","),
        calls.join(","),
        seg.join(","),
        relative.join(","),
        use_list,
    )
}

/// The defining crate's own record of each body owner: its kind, span and
/// the expansions that defined it, with the crate's source hashes. Metadata
/// does not carry `expn_that_defined` for functions, so a caller cannot read
/// it for a function in another crate.
fn definitions(tcx: TyCtxt<'_>) -> String {
    let facts = Facts { tcx };
    let mut owners = Vec::new();
    for owner in tcx.hir_body_owners() {
        let chain = facts.definition_chain(owner.to_def_id());
        owners.push(format!(
            "{{\"owner\":{},\"kind\":{},\"span\":{},\"ident\":{},\"definitionChain\":[{}]}}",
            esc(&tcx.def_path(owner.to_def_id()).to_string_no_crate_verbose()),
            esc(&format!("{:?}", tcx.def_kind(owner))),
            facts.place_json(tcx.def_span(owner)),
            tcx.def_ident_span(owner.to_def_id())
                .map(|s| facts.place_json(s))
                .unwrap_or_else(|| "null".into()),
            chain
                .iter()
                .map(|e| facts.expn_json(*e))
                .collect::<Vec<_>>()
                .join(",")
        ));
    }
    let mut files = Vec::new();
    for sf in tcx.sess.source_map().files().iter() {
        if let FileName::Real(_) = sf.name {
            let name = facts.file_name(&sf.name);
            if !name.starts_with('/') {
                files.push(format!(
                    "{{\"file\":{},\"hash\":{}}}",
                    esc(&name),
                    esc(&format!("{:?}", sf.src_hash))
                ));
            }
        }
    }
    format!(
        "{{\"compiler\":{},\"crate\":{},\"test\":{},\"files\":[{}],\"owners\":[{}]}}\n",
        esc(rustc_interface::util::rustc_version_str().unwrap_or("unknown")),
        esc(tcx.crate_name(rustc_hir::def_id::LOCAL_CRATE).as_str()),
        tcx.sess.is_test_crate(),
        files.join(","),
        owners.join(",")
    )
}

struct Definitions {
    out: std::path::PathBuf,
}

impl Callbacks for Definitions {
    fn after_analysis<'tcx>(
        &mut self,
        _compiler: &rustc_interface::interface::Compiler,
        tcx: TyCtxt<'tcx>,
    ) -> Compilation {
        std::fs::write(&self.out, definitions(tcx)).expect("write definitions");
        Compilation::Continue
    }
}

struct Receipt {
    out: std::path::PathBuf,
}

impl Callbacks for Receipt {
    fn after_analysis<'tcx>(
        &mut self,
        _compiler: &rustc_interface::interface::Compiler,
        tcx: TyCtxt<'tcx>,
    ) -> Compilation {
        let json = collect(tcx);
        std::fs::write(&self.out, json).expect("write receipt");
        Compilation::Continue
    }
}

struct Plain;
impl Callbacks for Plain {}

fn main() {
    // Cargo passes the real rustc path first when this is a wrapper.
    let mut args: Vec<String> = std::env::args().collect();
    if args.len() > 1 && args[1].ends_with("rustc") {
        args.remove(1);
    }
    let wanted = std::env::var("C101_CRATE").ok();
    let crate_name = args
        .windows(2)
        .find(|w| w[0] == "--crate-name")
        .map(|w| w[1].clone());
    if !args
        .iter()
        .any(|a| a == "--sysroot" || a.starts_with("--sysroot="))
        && let Ok(sysroot) = std::env::var("C101_SYSROOT")
    {
        args.push("--sysroot".into());
        args.push(sysroot);
    }
    let is_test = args.iter().any(|a| a == "--test");
    let selected = wanted.is_some() && crate_name == wanted && is_test;
    // Library compilations whose definitions a receipt may need.
    let defining = !is_test
        && crate_name.as_ref().is_some_and(|name| {
            std::env::var("C101_DEFINITIONS")
                .is_ok_and(|list| list.split(',').any(|wanted| wanted == name))
        });
    if defining {
        let dir = std::env::var("C101_OUT").expect("C101_OUT");
        let out =
            std::path::Path::new(&dir).join(format!("{}.definitions.json", crate_name.unwrap()));
        rustc_driver::run_compiler(&args, &mut Definitions { out });
    } else if selected {
        let dir = std::env::var("C101_OUT").expect("C101_OUT");
        let out = std::path::Path::new(&dir).join(format!("{}.json", crate_name.unwrap()));
        rustc_driver::run_compiler(&args, &mut Receipt { out });
    } else {
        rustc_driver::run_compiler(&args, &mut Plain);
    }
}
