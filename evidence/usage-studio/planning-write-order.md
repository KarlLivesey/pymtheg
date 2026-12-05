# Planning writes in call order over MCP

Reproducer: an initialised project, one MCP connection. Send
`requirement_links {action: requirement, id: R1}` and, without waiting for its
reply, `plan_versions {action: start, id: v1, items: [{item: R1}]}`.

```
main:        plan_versions reply: error This project has no planning records yet. …
this branch: plan_versions reply: ok
```

On main the plan change ran while the requirement job was still running and
did not find R1. Now every planning write on a connection (link writes,
plan_versions changes, implementation writes) runs after the earlier ones
have finished.
