# C-41 integration with C-46

Source commit: `4f242bc75a1e42e6306b074c5dd19e1b3ea848d2`.
C-46 merge on main: `4d166471`.
Source tree: `93fb30c0115f983be71cf8f3eb2f4f1d68e919cb`.

The integration resolved the TypeScript module-version declaration to 53
and kept both features. The core build and repository formatting check
passed. All 62 literal-member and entry-convention tests passed, with no
failures or skips. Earlier integration previews also passed the broader
285-test TypeScript selection and an 85-test combined feature selection.
C-41's corpus comparisons in the change note predate this integration.
