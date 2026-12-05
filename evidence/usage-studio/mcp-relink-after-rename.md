# Relink a requirement link after a rename

Reproducer: an MCP client links R2 to `createJSONStorage`, renames the function
to `createJsonStorage`, then checks. The check reports the link `missing`
with the renamed function as a suggestion.

Before: `refresh` refused a missing link, so the agent needed three calls and
the link got a new ID:

```
refresh -> status=refused "only ok, changed or moved links can be refreshed"
add     -> new link to createJsonStorage
remove  -> old link removed
```

After: one explicit call keeps the link ID and its history.

```
check after rename: state=missing, suggestion=createJsonStorage
refresh {link, to: <suggestion ref>}: status=refreshed, same id,
  "now records createJsonStorage in src/persist.ts as reviewed (it recorded createJSONStorage)"
check: status=ok
```

CLI: `pymtheg link refresh bcf54a0e --to loadStorage` relinks (exit 0);
`--to nothingHere` says "No symbol matches … Nothing was changed." (exit 1).
