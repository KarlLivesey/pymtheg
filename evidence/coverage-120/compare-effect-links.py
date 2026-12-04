# SPDX-License-Identifier: MIT
# Usage: python3 compare-effect-links.py BASELINE_GRAPH CANDIDATE_GRAPH
import collections
import hashlib
import json
import pathlib
import sqlite3
import sys

def dump(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'))

def checksum(values):
    result = hashlib.sha256()
    for key, value in sorted(values.items()):
        result.update((dump([key, value]) + '\n').encode())
    return result.hexdigest()

def read(path):
    db = sqlite3.connect(pathlib.Path(path).as_uri() + '?immutable=1&mode=ro', uri=True)
    with db:
        db.execute('pragma query_only=on')
        files = dict(db.execute("select path,json_extract(body,'$.hash') from graph_files"))
        assert len(files) and all(files.values())
        symbols = {}
        for ident, file, kind, anchor, ordinal in db.execute(
            "select id,file,kind,json_extract(body,'$.identity'),json_extract(body,'$.ordinal') from graph_symbols"
        ):
            symbols[ident] = (file, kind, anchor, ordinal)
        libraries, candidates = collections.defaultdict(list), collections.defaultdict(list)
        for link, *target in db.execute(
            'select link,role,kind,ecosystem,unit,symbol,version,version_source,evidence from graph_library_targets'
        ):
            libraries[link].append(tuple(item or '' for item in target))
        for link, symbol, kind in db.execute('select link,symbol,kind from graph_candidates'):
            candidates[link].append((symbols[symbol], kind))
        decisions = {}
        for ident, file, kind, origin, module, resolution, target, text in db.execute(
            'select id,file,kind,origin,module,resolution,target,body from graph_links'
        ):
            item = json.loads(text)
            source_range = item.get('range') or {}
            key = (file, module, kind, origin, item.get('sourceKey') or '', source_range.get('start', -1),
                   source_range.get('end', -1), item.get('targetName') or '')
            target = symbols[target] if target else None
            data = item.get('data') or {}
            reason = data.get('reason') or ''
            row = (resolution, target, sorted(libraries.get(ident, ())),
                   sorted(candidates.get(ident, ()), key=dump), reason, data)
            decisions.setdefault(key, []).append(row)
    db.close()
    return files, {site: sorted(rows,key=dump) for site,rows in decisions.items()}

before_files, before = read(sys.argv[1])
after_files, after = read(sys.argv[2])
assert before_files == after_files
assert before.keys() == after.keys()
assert all(len(before[key]) == len(after[key]) == 1 for key in before)
stats, gained, withdrawn, retargeted, transitions = [collections.Counter() for _ in range(5)]
examples = collections.defaultdict(list)
for key in sorted(before):
    old, new = before[key], after[key]
    for previous, current in zip(old, new):
        stats['links'] += 1
        if previous == current:
            stats['equalIncludingNotes'] += 1
            continue
        stats['changed'] += 1
        if previous[:4] == current[:4]:
            stats['equalOutcomeAndTargetsChangedNotes'] += 1
        old_definite = previous[0] in ('resolved', 'library')
        new_definite = current[0] in ('resolved', 'library')
        if not old_definite and new_definite:
            gain = (key[2], current[0], previous[4], key[-1].split('.')[0])
            gained[gain] += 1
        elif old_definite and not new_definite:
            withdrawn[(key[2], previous[0], current[0], current[4], key[-1])] += 1
        elif old_definite and new_definite and previous[:3] != current[:3]:
            retargeted[(key[2], previous[0], current[0], key[-1])] += 1
            sample = examples['retargeted']
            if len(sample) < 10:
                sample.append([key[0],key[-1],previous[:3],current[:3]])
        if previous[0] != current[0]:
            transitions[(previous[0], current[0])] += 1
print(dump({
    'storedFileHashes': {'files':len(before_files), 'sha256':checksum(before_files)},
    'normalizedLinks': {'baseline':checksum(before), 'candidate':checksum(after)},
    'duplicatedSites':sum(len(rows)>1 for rows in before.values()),
    'totals':dict(stats), 'gainedTotal':gained.total(), 'withdrawnTotal':withdrawn.total(),
    'retargetedTotal':retargeted.total(), 'topGains':gained.most_common(15),
    'topWithdrawals':withdrawn.most_common(20), 'topRetargets':retargeted.most_common(20),
    'outcomeTransitions':transitions.most_common(), 'examples':dict(examples),
}))
