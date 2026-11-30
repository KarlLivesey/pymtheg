#!/usr/bin/env python3
"""Compare the canonical graph rows, streaming without printing source or paths."""
import itertools
import json
from pathlib import Path
import sqlite3
import sys

TABLES = {
    "graph_files": "path",
    "graph_contexts": "path",
    "graph_parse_failures": "path",
    "graph_symbols": "id",
    "graph_links": "id",
    "graph_candidates": "link,symbol",
    "graph_library_targets": "link,id,role",
}


def compare(left, right):
    result = {}
    for table, order in TABLES.items():
        columns = [
            db.execute(f"PRAGMA table_info({table})").fetchall()
            for db in (left, right)
        ]
        if columns[0] != columns[1] or not columns[0]:
            raise RuntimeError(f"Schema mismatch: {table}")
        counts = [
            db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            for db in (left, right)
        ]
        cursors = [
            db.execute(f"SELECT * FROM {table} ORDER BY {order}")
            for db in (left, right)
        ]
        differences = sum(
            a != b for a, b in itertools.zip_longest(*cursors)
        )
        result[table] = {"rows": counts, "differentPositions": differences}
    projects = [
        db.execute("SELECT value FROM graph_meta WHERE key='project'").fetchone()
        for db in (left, right)
    ]
    result["project"] = {"equal": projects[0] is not None and projects[0] == projects[1]}
    return result


def main():
    if len(sys.argv) != 3:
        raise SystemExit("Usage: compare-stores.py LEFT RIGHT")
    databases = [
        sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True)
        for path in sys.argv[1:]
    ]
    try:
        for db in databases:
            db.execute("PRAGMA query_only=ON")
        result = compare(*databases)
        equal = result["project"]["equal"] and all(
            value["differentPositions"] == 0
            for key, value in result.items() if key != "project"
        )
        print(json.dumps({"equal": equal, "tables": result}, indent=2))
        return 0 if equal else 1
    finally:
        for db in databases:
            db.close()


if __name__ == "__main__":
    raise SystemExit(main())
