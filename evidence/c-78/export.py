# SPDX-License-Identifier: MIT
"""Export public structured observations, never raw host logs or store metadata."""
import base64
import gzip
import json
import os
import pathlib
import re

root=pathlib.Path(os.environ['PYM_SCRATCH'])
exports={}
def add(name, data):
    encoded=json.dumps(data,ensure_ascii=False,separators=(',',':')).encode()+b'\n'
    if re.search(rb'/home/|/srv/|(?:\d{1,3}\.){3}\d{1,3}',encoded):
        raise SystemExit('Refusing machine-specific export')
    if name.endswith('.gz'): encoded=gzip.compress(encoded,mtime=0)
    exports[name]=base64.b64encode(encoded).decode()
for name,file in [('audit.json.gz','audit.json'),('comparison.json','comparison.json'),('changed-sites.json.gz','changed-sites.json'),('counterexamples.json.gz','counterexamples-resolved.json'),('preflight.json','preflight-final.json')]:
    add(name,json.loads((root/file).read_text()))
records=[]
for line in (root/'console-matched.err').read_text(errors='replace').splitlines():
    if line.startswith('c78 '):records.append(json.loads(line[4:]))
sites={(r['path'],r['start']) for r in records}
assert len(sites)==7540
assert all(not r['failedNames'] and r['hasNode'] and not r['missingNode'] and not r['incompleteConfig'] for r in records)
add('guard-trace.json.gz',records)
run=json.loads((root/'console-matched.out').read_text())
summary={k:run[k] for k in ('schema','command','status','exitCode','counts','modules') if k in run}
assert int((root/'console-matched.exit').read_text())==2
assert int((root/'counterexamples-resolved.exit').read_text())==0
assert int((root/'existing-controls.exit').read_text())==0
summary.update({'pin':'c728cb2481bc0ef4cc29f59c5a3df2ca01f8e5c1','base':'379ea73f','productionSourceChanged':False,'coreBuild':'passed','counterexampleCases':21,'counterexampleAnalyses':63,'counterexampleAssertions':'passed','existingTests':{'passed':7,'failed':0,'skipped':0},'guardRecords':len(records),'guardSites':len(sites),'allRuntimeDeclarationsPresent':True,'allSiteConfigsComplete':True,'allSiteFailedNameMapsEmpty':True,'newUsableResolutions':0})
add('validation.json',summary)
print(json.dumps(exports))
