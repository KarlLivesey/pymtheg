# Fields reached through a `Deref` owner

Main `381a227d` against this branch, source only with fetched crates; every
Rust link compared site by site.

| Pins | Main | Branch |
| --- | ---: | ---: |
| dioxus, crossbeam, rustls (260,296 links) | 53.25% | 53.26% |
| helix, actix-web, tauri (268,723 links) | 56.41% | 56.41% |

dioxus gains 19, nothing is lost or changed. They are `RefCell::borrow_mut`
on fields reached through an `Rc<Runtime>` / `Rc<Inner>` field
(`self.runtime.dirty_tasks.borrow_mut()`); all 19 checked, none wrong.
crossbeam's `Arc<CachePadded<Inner<T>>>` chains reach the target but stop
at generic field types, a separate gap.
