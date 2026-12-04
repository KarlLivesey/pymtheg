#!/usr/bin/env python3
"""Summarize the Embassy pin's captured layout with Python 3.11+.

Paths and dependencies are declarations. Cargo metadata is needed to verify
the actual workspace, selected dependencies and targets of a build.
"""

import json
import posixpath
import sys
import tomllib
from collections import Counter, defaultdict
from pathlib import Path


def load(file):
    return tomllib.loads(file.read_text(encoding="utf-8"))


def dependencies(doc):
    for scope, owner in [("", doc), ("workspace", doc.get("workspace", {})),
                         *doc.get("target", {}).items()]:
        for kind in ("dependencies", "dev-dependencies", "build-dependencies"):
            for alias, value in owner.get(kind, {}).items():
                yield scope, kind, alias, value if isinstance(value, dict) else {}
    for scope, table in [("replace", doc.get("replace", {})),
                         *doc.get("patch", {}).items()]:
        for alias, value in table.items():
            if isinstance(value, dict):
                yield scope, "override", alias, value


def cohort(path):
    if path.startswith("examples/"):
        return "examples"
    if path.startswith(("tests/", "ci/", "tools/", "docs/")):
        return path.partition("/")[0]
    if len(path.split("/")) == 2:
        return "top-level packages"
    return "other"


def main(root):
    files = sorted(p.relative_to(root).as_posix() for p in root.rglob("*")
                   if p.is_file())
    file_set = set(files)
    manifests = [p for p in files if Path(p).name == "Cargo.toml"]
    docs = {p: load(root / p) for p in manifests}
    workspaces = {p: d["workspace"] for p, d in docs.items() if "workspace" in d}
    declared_owners = defaultdict(set)
    for path, ws in workspaces.items():
        directory = (root / path).parent
        excluded = {p for pattern in ws.get("exclude", []) for p in directory.glob(pattern)}
        for pattern in ws.get("members", []):
            for p in directory.glob(pattern):
                if p not in excluded and (p / "Cargo.toml").is_file():
                    declared_owners[(p / "Cargo.toml").relative_to(root).as_posix()].add(path)

    rows = {}
    for path, doc in docs.items():
        directory = posixpath.dirname(path)
        package = doc.get("package", {})
        explicit_workspace = package.get("workspace")
        owner_hint = sorted(declared_owners[path])
        if explicit_workspace is not None:
            owner_hint = [posixpath.normpath(posixpath.join(directory, explicit_workspace, "Cargo.toml"))]
        locks = sorted({posixpath.join(posixpath.dirname(p), "Cargo.lock")
                        for p in [path, *owner_hint]} & file_set)
        configs = [p for parent in [Path(directory), *Path(directory).parents]
                   for suffix in ("config", "config.toml")
                   if (p := (parent / ".cargo" / suffix).as_posix()) in file_set]
        lib = doc.get("lib", {})
        lib_path = posixpath.join(directory, lib.get("path", "src/lib.rs"))
        build = package.get("build", "build.rs")
        build_path = posixpath.join(directory, build if isinstance(build, str) else "build.rs")
        path_edges = []
        registry_edges = []
        git_edges = []
        workspace_edges = []
        for scope, kind, alias, value in dependencies(doc):
            if "path" in value:
                dest = posixpath.normpath(posixpath.join(directory, value["path"], "Cargo.toml"))
                path_edges.append([scope, kind, alias, dest, dest in docs, value.get("optional", False)])
            if "git" in value:
                git_edges.append([scope, kind, alias])
            if "version" in value or not value:
                if "path" not in value and "git" not in value:
                    registry_edges.append([scope, kind, alias])
            if value.get("workspace") is True:
                workspace_edges.append([scope, kind, alias])
        rows[path] = {
            "name": package.get("name"), "version": package.get("version"),
            "declaredWorkspace": owner_hint,
            "lockfiles": locks, "configs": configs,
            "lib": lib_path if lib_path in file_set and package.get("autolib") is not False else None,
            "libCrateTypes": lib.get("crate-type", []),
            "procMacro": lib.get("proc-macro", False),
            "build": build_path if build is not False and build_path in file_set else None,
            "explicitTargets": {k: doc[k] for k in ("bin", "example", "test", "bench") if k in doc},
            "defaultFeatures": doc.get("features", {}).get("default", []),
            "embassyBuildMatrix": package.get("metadata", {}).get("embassy", {}).get("build", []),
            "pathDeps": path_edges, "gitDeps": git_edges,
            "registryDeps": registry_edges, "workspaceDeps": workspace_edges,
        }

    sources = defaultdict(Counter)
    for file in files:
        if not file.endswith(".rs"):
            continue
        parent = next((p for d in Path(file).parents
                       if (p := (d / "Cargo.toml").as_posix()) in docs), None)
        group = parent or "unowned by directory"
        sources[group]["files"] += 1
        sources[group]["lines"] += len((root / file).read_bytes().splitlines())

    cohorts = defaultdict(Counter)
    for path, stats in sources.items():
        cohorts[cohort(path) if path in docs else path].update(stats)
    for path in manifests:
        cohorts[cohort(path)]["manifests"] += 1
    configs = {p: load(root / p) for p in files
               if p.endswith((".cargo/config", ".cargo/config.toml"))}
    toolchains = {p: (root / p).read_text(encoding="utf-8").strip() for p in files
                  if Path(p).name in ("rust-toolchain", "rust-toolchain.toml")}
    result = {
        "rootManifest": "Cargo.toml" in docs,
        "manifestCount": len(manifests),
        "depthOne": sum(p.count("/") == 1 for p in manifests),
        "workspaces": {p: {"package": rows[p]["name"], "members": ws.get("members", []),
                           "exclude": ws.get("exclude", [])} for p, ws in workspaces.items()},
        "cohorts": cohorts, "configs": configs, "toolchains": toolchains,
        "sourcesByClosestManifest": sources, "manifests": rows,
    }
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
