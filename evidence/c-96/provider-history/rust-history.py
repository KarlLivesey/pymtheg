# SPDX-License-Identifier: MIT
"""Read public upstream rustc release source and record attribute-dispatch anchors."""

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import sys
from urllib.error import HTTPError
from urllib.request import urlopen

REMOTE = "https://github.com/rust-lang/rust.git"
RAW = "https://raw.githubusercontent.com/rust-lang/rust"
INTRO = "83f553c95c4a7cfd44ec00ce056708a7022b7bf7"
BEFORE = "5a5027519a4a634baa6cde5b698b907d27fbe6b3"
MILESTONES = ["1.41.0", "1.50.0", "1.60.0", "1.65.0", "1.75.0", "1.84.0"]
REFS = ["1.8[5-9].*", "1.9[0-9].*", "1.100.*", *[v + "*" for v in MILESTONES]]
SCRATCH = Path(sys.argv[1])


def fetch(revision, paths, *, optional=False):
    for path in paths:
        local = SCRATCH / revision / path
        if not local.is_file():
            try:
                with urlopen(f"{RAW}/{revision}/{path}", timeout=30) as response:
                    data = response.read()
            except HTTPError as error:
                if error.code == 404:
                    continue
                raise
            local.parent.mkdir(parents=True, exist_ok=True)
            local.write_bytes(data)
        return path, local.read_text(encoding="utf-8")
    if not optional:
        raise RuntimeError(f"{revision} has no source among {paths}")
    return "", ""


def anchor(source, pattern):
    path, text = source
    match = re.search(pattern, text, re.M)
    if match is None:
        raise RuntimeError(f"Missing {pattern!r} in {path}")
    return [path, text.count("\n", 0, match.start()) + 1]


def has(source, text):
    return text in source[1]


def check(release, revision):
    expander = fetch(revision, [
        "compiler/rustc_expand/src/expand.rs", "src/libsyntax_expand/expand.rs",
    ])
    builtins = fetch(revision, [
        "compiler/rustc_feature/src/builtin_attrs.rs", "src/librustc_feature/builtin_attrs.rs",
        "src/libsyntax/feature_gate/builtin_attrs.rs",
    ])
    features = fetch(revision, [
        "compiler/rustc_feature/src/unstable.rs", "compiler/rustc_feature/src/active.rs",
        "src/librustc_feature/active.rs", "src/libsyntax/feature_gate/active.rs",
    ])
    resolver = fetch(revision, [
        "compiler/rustc_resolve/src/macros.rs", "src/librustc_resolve/macros.rs",
    ])
    ident = fetch(revision, ["compiler/rustc_resolve/src/ident.rs"], optional=True)
    parser = fetch(revision, [
        "compiler/rustc_attr_parsing/src/attributes/crate_level.rs",
    ], optional=True)
    attrs = fetch(revision, [
        "compiler/rustc_ast/src/attr/mod.rs", "compiler/rustc_ast/src/attr.rs",
        "src/libsyntax/attr/mod.rs", "src/libsyntax/attr.rs",
    ])
    config = fetch(revision, [
        "compiler/rustc_expand/src/config.rs", "src/librustc_parse/config.rs", "src/libsyntax/config.rs",
    ])
    old_table = has(builtins, "register_tool, CrateLevel")
    placement = "legacy CrateLevel"
    if not old_table:
        registration = parser[1].split("struct RegisterToolParser", 1)[1][:7500]
        targets = re.search(r"const ALLOWED_TARGETS[^=]*=\s*([^;]+);", registration)
        assert targets is not None, release
        placement = " ".join(targets[1].split())
        assert "path.word()" in registration or "expected_identifier" in registration
    dispatch_marker = r"!name\.is_some_and\(rustc_feature::is_builtin_attr_name\)|!is_builtin_attr\(a\)"
    try:
        dispatch = anchor(expander, dispatch_marker)
    except RuntimeError:
        dispatch = anchor(expander, r"!.*is_builtin_attr")
    anchors = {
        "dispatchExclusion": dispatch,
        "cfgAttrExpansion": anchor(config, r"\bfn (?:process_cfg_attr|expand_cfg_attr)\b"),
        "registrationBuiltin": anchor(builtins, r"\b(?:sym::)?register_tool,"),
        "featureBuiltin": anchor(builtins, r"\b(?:sym::)?feature,"),
        "unstableFeature": anchor(features, r"\bregister_tool,\s*\"1\.41\.0\""),
        "registeredTools": anchor(resolver, r"\b(?:sym::register_tool|AttributeKind::RegisterTool|AttributeKind::Register(?:ed)?(?:Attr|Lint)Tools)\b"),
        "registrationPlacement": anchor(
            builtins if old_table else parser,
            r"register_tool, CrateLevel" if old_table else r"\bstruct RegisterToolParser\b",
        ),
        "finalBuiltinLookup": anchor(resolver, r"let builtin_attrs = mem::take"),
        "builtinConflict": anchor(
            ident if has(ident, "Some(AmbiguityKind::BuiltinAttr)") else resolver,
            r"Some\(AmbiguityKind::BuiltinAttr\)",
        ),
        "singleSegmentName": anchor(
            attrs, r"(?:single-segment attribute|attr\.path\.segments\.len\(\) == 1|self\.path\.segments\.len\(\) == 1)",
        ),
    }
    return {
        "release": release, "commit": revision, "anchors": anchors,
        "registrationPlacementPolicy": placement,
        "sourceSha256": {
            path: sha256((SCRATCH / revision / path).read_bytes()).hexdigest()
            for path in sorted({row[0] for row in anchors.values()})
        },
    }


def main():
    refs = subprocess.check_output(
        ["git", "ls-remote", "--tags", REMOTE, *["refs/tags/" + pattern for pattern in REFS]],
        text=True,
    )
    commits = {}
    for line in refs.splitlines():
        sha, ref = line.split()
        if ref.endswith("^{}"):
            tag = ref.removeprefix("refs/tags/").removesuffix("^{}")
            if re.fullmatch(r"1\.\d+\.\d+", tag) and tuple(map(int, tag.split("."))) <= (1, 100, 1):
                commits[tag] = sha
    assert all(f"1.{minor}.0" in commits for minor in range(85, 101))
    old_features = fetch(BEFORE, ["src/libsyntax/feature_gate/active.rs"])
    old_builtins = fetch(BEFORE, ["src/libsyntax/feature_gate/builtin_attrs.rs"])
    before_check = fetch(BEFORE, ["src/libsyntax/feature_gate/check.rs"])
    assert not has(old_features, "register_tool") and not has(old_builtins, "register_tool")
    assert has(old_builtins, "feature,")
    versions = [
        ("introduction", INTRO),
        *sorted(commits.items(), key=lambda row: tuple(map(int, row[0].split(".")))),
    ]
    def checked(row):
        try:
            return check(*row)
        except RuntimeError as error:
            return {"release": row[0], "error": str(error)}

    with ThreadPoolExecutor(max_workers=8) as executors:
        receipts = list(executors.map(checked, versions))
    errors = [row for row in receipts if "error" in row]
    if errors:
        raise RuntimeError(json.dumps(errors, indent=2))
    print(json.dumps({
        "beforeIntroduction": {
            "commit": BEFORE,
            "registerToolInFeatureOrBuiltinTable": False,
            "otherFeatureBecomesLibraryFeature": anchor(
                before_check, r"features\.declared_lib_features\.push",
            ),
        },
        "firstFeatureReleaseMarker": "1.41.0",
        "edition2024Floor": "1.85.0", "checkedThrough": "1.100.1",
        "revisions": receipts,
    }, indent=2))


if __name__ == "__main__":
    main()
