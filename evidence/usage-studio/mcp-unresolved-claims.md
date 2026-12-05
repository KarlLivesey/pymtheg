# check_design names its unresolved claims

Reproducer: an MCP client calls `check_design` on a new design whose two
operations declare different cost metrics (`readStorage` declares `io_ops`,
`notify` declares `calls`).

Before: exit 2, no findings, and only counts.

```
"findings":{"errors":0,"warnings":0,...},
"results":{"total":14,"complete":10,"unresolved":4,...},
"meaning":"Some requested claims remain unresolved. Do not treat them as passed."
```

The model had to page `read_run section=properties` (14 items, about 10 KB)
to learn which four claims were open.

After: the same call names them.

```
"unresolvedClaims":[
 {"propertyId":"design/store.pym#readStorage/cost/calls","analysisKind":"cost","reason":"unknown(no calls summary for readStorage)"},
 {"propertyId":"design/store.pym#notify/cost/io_ops","analysisKind":"cost","reason":"unknown(no io_ops summary for notify)"},
 {"propertyId":"design/store.pym#hydrate/cost/calls","analysisKind":"cost","reason":"unknown(no calls summary for readStorage)"},
 {"propertyId":"design/store.pym#publish/cost/io_ops","analysisKind":"cost","reason":"listeners * unknown(no io_ops summary for notify)"}],
"meaning":"Some requested claims remain unresolved; results.unresolvedClaims names the first of them and why. Do not treat them as passed."
```
