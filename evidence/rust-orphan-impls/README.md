# A foreign-trait impl in another crate is no impl for a type path

Main `9644f007` against this branch, source only with fetched crates; every
Rust link compared site by site.

| Pins | Main | Branch |
| --- | ---: | ---: |
| actix-web, helix, ratatui (240,907 links) | 57.14% | 57.14% |

1 gained (helix `Url::from_str` -> `impl FromStr for Url::from_str`), 0
lost or changed. On actix-web the rule removes the only "unknown impl"
blocker of `Type::default()` (actix-files' `impl Default for Flags`), but
the same calls stay withheld by macro opacity at the call site
(`pin_project!`, `assert_impl_all!`, `bitflags!`, derives).
