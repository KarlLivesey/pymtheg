"""Compare Level 2 identities on the production Nitro source-only and installed graphs."""

# Usage: python3 production-target-audit.py SOURCE_GRAPH INSTALLED_GRAPH
# SPDX-License-Identifier: MIT
from collections import Counter, defaultdict
import json
from pathlib import Path
import sqlite3
import sys


def read_graph(path):
    uri = Path(path).resolve().as_uri() + "?mode=ro&immutable=1"
    with sqlite3.connect(uri, uri=True) as db:
        libraries = defaultdict(list)
        for link, role, ecosystem, unit, symbol in db.execute(
            "SELECT link, role, ecosystem, unit, symbol FROM graph_library_targets"
        ):
            libraries[link].append((role, ecosystem, unit, symbol))
        checkout_candidates = {
            link for (link,) in db.execute("SELECT DISTINCT link FROM graph_candidates")
        }
        sites = {}
        for link, raw, resolution, target in db.execute(
            """SELECT l.id, l.body, l.resolution, t.body FROM graph_links l
               LEFT JOIN graph_symbols t ON l.target = t.id
               WHERE l.module = 'typescript'"""
        ):
            row = json.loads(raw)
            span = row["range"]
            site = (row["file"], row["kind"], span["start"], span["end"],
                    row["targetName"], row["origin"])
            assert site not in sites, site
            data = row.get("data") or {}
            reason = data.get("reason")
            identity = None
            if resolution == "resolved":
                declaration = json.loads(target)
                identity = ("checkout", declaration["file"], declaration["kind"],
                            declaration["identity"], declaration["ordinal"])
            elif resolution == "library":
                [(ecosystem, unit, symbol)] = [
                    value[1:] for value in libraries[link] if value[0] == "target"
                ]
                if symbol or (row["kind"] == "imports" and not reason):
                    identity = ("library", ecosystem, unit, symbol)
            elif resolution == "ambiguous" and data.get("mergedGlobal") and link not in checkout_candidates:
                candidates = sorted(
                    value[1:] for value in libraries[link] if value[0] == "candidate"
                )
                if (len({item[:2] for item in candidates}) >= 2
                        and all(item[1] and item[2] for item in candidates)):
                    identity = ("merged", *candidates)
            sites[site] = (identity, resolution, reason)
        return sites


def changed_identity(old, new):
    if old[0] != "library" or new[0] != "library":
        return f"{old[0]} to {new[0]}"
    if old[1:3] != new[1:3]:
        return "library unit or ecosystem changed"
    if old[1:3] == ("npm", "vitest") and (old[3], new[3]) == ("expect", "globalExpect"):
        return "Vitest expect export alias"
    if old[3] and new[3] and old[3].partition(":")[2] == new[3]:
        return "same unit, old subpath prefix dropped"
    return "same unit, other identity change"


def audit(before, after):
    assert before.keys() == after.keys()
    totals = Counter()
    retargets = Counter()
    vitest_alias_kinds = Counter()
    withdrawals = Counter()
    withdrawal_units = Counter()
    for site, (old, _, _) in before.items():
        new, resolution, reason = after[site]
        if old == new:
            totals["preserved" if old else "open"] += 1
        elif old is None:
            totals["gain"] += 1
        elif new is None:
            totals["withdrawal"] += 1
            outcome = f"{resolution}/{reason}" if reason else resolution
            withdrawals[outcome] += 1
            if old[0] == "library":
                withdrawal_units[old[2]] += 1
        else:
            totals["retarget"] += 1
            category = changed_identity(old, new)
            retargets[category] += 1
            if category == "Vitest expect export alias":
                vitest_alias_kinds[site[1]] += 1
    return {
        "sites": len(before),
        "sourceLevel2": totals["preserved"] + totals["retarget"] + totals["withdrawal"],
        "installedLevel2": totals["preserved"] + totals["retarget"] + totals["gain"],
        "transitions": totals,
        "retargets": retargets,
        "vitestAliasKinds": vitest_alias_kinds,
        "withdrawals": withdrawals,
        "withdrawalUnits": withdrawal_units,
    }


if __name__ == "__main__":
    source, installed = sys.argv[1:]
    print(json.dumps(audit(read_graph(source), read_graph(installed)), indent=2, sort_keys=True))
