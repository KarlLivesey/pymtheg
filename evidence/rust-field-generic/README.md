# A field of the struct's own parameter

#503's head (`13403ba5`) against this branch, source only with fetched
crates; every Rust link compared site by site.

| Pins | Before | After |
| --- | ---: | ---: |
| dioxus, alacritty, helix (277,320 links) | 60.93% | 60.93% |

8 gained (alacritty 7, dioxus 1), 0 lost or changed. Example: alacritty's
`input::Processor<EventProxy, ActionContext<'_, Notifier, EventProxy>>` has
`ctx: A`, so `self.ctx.message_buffer.push(..)` now reaches
`MessageBuffer::push`. All 8 checked; none wrong. Fields whose owner argument
is itself a type parameter (`wtr: W` inside `impl<W>`) stay gaps.
