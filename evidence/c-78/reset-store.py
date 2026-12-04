# SPDX-License-Identifier: MIT
"""Retain the baseline project identity for an exact cold comparison."""
import pathlib
import sqlite3
import sys
root=pathlib.Path(sys.argv[1])
original=sqlite3.connect(f'file:{root}/manager.sqlite?mode=ro',uri=True)
trial=sqlite3.connect(root/'checkout/.pymtheg/rebuildable/graph.sqlite')
backup=sqlite3.connect(root/'first-console.sqlite')
trial.backup(backup)
backup.close()
project=original.execute('SELECT value FROM graph_meta WHERE key=?',('project',)).fetchone()[0]
with trial:
    for table in ('graph_library_targets','graph_candidates','graph_links','graph_symbols','graph_parse_failures','graph_contexts','graph_files'):
        trial.execute(f'DELETE FROM {table}')
    trial.execute('DELETE FROM graph_meta WHERE key<>?',('schema',))
    trial.execute('INSERT INTO graph_meta(key,value) VALUES(?,?)',('project',project))
trial.close()
original.close()
print('Prepared empty scratch store with matching baseline project identity')
