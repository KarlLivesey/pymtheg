# Retired MCP implementation tools: the same answers from the code graph

Reproducer: one small TS project (`app.ts` with `total`), requirement R1, an
MCP client on main and on this branch.

```
before implementation tools listed: compare_implementation, read_implementation, observe_implementation, link_implementation, unlink_implementation
before observe_implementation: revision 63a5b025
before read_implementation existing: total(function)
before read_implementation gaps: plan:R1:unlinked

after implementation tools listed: none
after code_graph index: 1 files
after code_graph search (existing code): total(function)
after requirement_links unlinked (gaps): plan:R1
after requirement_links add (link): Linked plan:R1 to typescript function total in app.ts.
after requirement_links list (linked code): total:ok
after requirement_links check (code changed): total:changed
after requirement_links difference (compare): -return n + 1; +return n + 2;
after requirement_links remove (unlink): removed
```
