# SPDX-License-Identifier: MIT
"""Print only structured relative-path diagnostics, never raw stderr/host paths."""
import json
import pathlib
import sys

root = pathlib.Path(sys.argv[1])
for label, filename in [('baseline', 'baseline.err'), ('detail', 'detail-recovered.err'), ('fresh-library', 'fresh-library.err'), ('profile', 'profile.err'), ('defer', 'defer.err'), ('defer-typeof', 'defer-typeof.err')]:
    path = root / filename
    if not path.exists():
        continue
    records = []
    for line in path.read_text(errors='replace').splitlines():
        for prefix in ('c76 ', 'c76-compiler '):
            if line.startswith(prefix):
                try:
                    record = json.loads(line[len(prefix):])
                    if prefix == 'c76-compiler ':
                        record['event'] = 'compiler-counters'
                    records.append(record)
                except json.JSONDecodeError:
                    pass
                break
    starts = [r for r in records if r.get('event') == 'query-start']
    ends = {r.get('op') for r in records if r.get('event') in ('query-end', 'query-deferred')}
    files = [r for r in records if r.get('event') == 'file-end']
    selected = [r for r in records if r.get('event') not in ('file-start', 'file-end', 'query-start', 'query-end')]
    if files:
        selected += [files[-1]]
    selected += [r for r in starts if r.get('op') not in ends]
    result = {'run': label, 'completedWarmFiles': len(files), 'events': selected}
    for suffix in ('exit', 'rss', 'out'):
        file = root / (label + '.' + suffix)
        if file.exists():
            value = file.read_text().strip()
            if suffix == 'out':
                try:
                    value = json.loads(value)
                except json.JSONDecodeError:
                    continue
            result[suffix] = value
    print(json.dumps(result))
