# SPDX-License-Identifier: MIT
"""Compare the copied warm store with the scratch-only guard experiment."""
import collections
import json
import pathlib
import sqlite3
import sys

root = pathlib.Path(sys.argv[1])
old = sqlite3.connect(f'file:{root / "manager.sqlite"}?mode=ro', uri=True)
new = sqlite3.connect(f'file:{root / "checkout/.pymtheg/rebuildable/graph.sqlite"}?mode=ro', uri=True)
def rows(db, table):
    return {row[0]: row[1:] for row in db.execute(f'SELECT * FROM {table}')}
assert old.execute("SELECT value FROM graph_meta WHERE key='project'").fetchone()==new.execute("SELECT value FROM graph_meta WHERE key='project'").fetchone(), 'Project identity differs'
old_links = rows(old, 'graph_links')
new_links = rows(new, 'graph_links')
assert old_links.keys() == new_links.keys(), 'Link identity set changed'
changed = []
unchanged_console = collections.Counter()
for key, before in old_links.items():
    after = new_links[key]
    # file, source, target, kind, body, module, origin, resolution
    b = json.loads(before[4]); a = json.loads(after[4])
    if before == after:
        if b['kind'] == 'calls' and b['targetName'] == 'console.log':
            unchanged_console[before[7]] += 1
        continue
    changed.append({'id': key, 'file': b['file'], 'range': b['range'],
                    'name': b['targetName'], 'kind': b['kind'],
                    'before': {'resolution': before[7], 'data': b.get('data')},
                    'after': {'resolution': after[7], 'data': a.get('data')}})
assert all(r['kind']=='calls' and r['name']=='console.log' and r['before']['data'].get('reason')=='external' for r in changed), 'A non-probe link changed'
assert len(changed) == 7540, 'Unexpected changed-site count'
for table in ('graph_symbols', 'graph_parse_failures'):
    assert rows(old, table) == rows(new, table), table+' changed'
probe_ids={r['id'] for r in changed}
assert set(old.execute('SELECT * FROM graph_candidates'))==set(new.execute('SELECT * FROM graph_candidates')), 'Candidate rows changed'
old_libraries={r for r in old.execute('SELECT * FROM graph_library_targets') if r[0] not in probe_ids}
new_libraries={r for r in new.execute('SELECT * FROM graph_library_targets') if r[0] not in probe_ids}
assert old_libraries==new_libraries, 'Non-probe library rows changed'
old_files = rows(old, 'graph_files'); new_files = rows(new, 'graph_files')
assert old_files.keys() == new_files.keys()
changed_files = []
for path, before in old_files.items():
    after = new_files[path]
    b=json.loads(before[0]); a=json.loads(after[0])
    # Check complete stored source records after removing only probed calls.
    def without_probe(f):
        f['result']['links']=[l for l in f['result']['links'] if not(l['kind']=='calls' and l['targetName']=='console.log')]
        return f
    assert without_probe(b)==without_probe(a), 'Non-probe file record changed: '+path
    assert before[1] == after[1]
    if before != after: changed_files.append(path)
failures=[p for p,r in new_files.items() if r[1]=='failed']
# Library rows include stable target IDs as well as owner, symbol and evidence.
new_targets=collections.defaultdict(list)
for r in new.execute('SELECT link,ecosystem,unit,symbol,version,version_source,evidence FROM graph_library_targets ORDER BY link,id'):
    new_targets[r[0]].append(dict(zip(['ecosystem','unit','symbol','version','versionSource','evidence'],r[1:])))
for r in changed:
    r['after']['libraries']=new_targets[r['id']]
    assert r['after']['resolution']=='unresolved'
    assert not r['after']['libraries']
    facts=r['after']['data'].get('libraryFacts',[])
    assert len(facts)==1
    t=facts[0]
    assert (t['ecosystem'],t['unit'],t['symbol'],t['version'])==('node','console','Console.prototype.log','20.19.43')
    assert r['after']['data'].get('assumes')==['no-unseen-declarations']
summary={'linkIdentities':len(old_links),'changedLinks':len(changed),'changedFiles':len(changed_files),
         'unchangedConsoleCalls':dict(unchanged_console),'unchangedOtherLinks':len(old_links)-len(changed),
         'matchingProjectIdentity':True,'candidatesExact':True,'nonProbeLibrariesExact':True,'symbolsExact':True,'parseFailuresExact':True,'nonProbeSourceRecordsExact':True,
         'failedFiles':failures,'rawTargetFact':changed[0]['after']['data']['libraryFacts'][0],'newUsableResolutions':0,'allLibraryRowsExact':set(old.execute('SELECT * FROM graph_library_targets'))==set(new.execute('SELECT * FROM graph_library_targets'))}
(root/'comparison.json').write_text(json.dumps(summary,indent=2)+'\n')
(root/'changed-sites.json').write_text(json.dumps(changed,separators=(',',':'))+'\n')
print(json.dumps(summary))
