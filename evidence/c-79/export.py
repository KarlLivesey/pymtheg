# SPDX-License-Identifier: MIT
import json,os,pathlib
root=pathlib.Path(os.environ['PYM_SCRATCH'])
records=[]
for line in (root/'rustix.err').read_text().splitlines():
    if line.startswith('c79 '):
        r=json.loads(line[4:]); records.append({k:r[k] for k in ('calls','compute','incomplete')})
summary={'equivalence':json.loads((root/'equivalence.out').read_text()),'rustix':{'records':records,'exit':int((root/'rustix.exit').read_text())},'tests':{}}
for r in summary['equivalence']:
    for side in ('reference','candidate'):
        r[side]={k:r[side][k] for k in ('calls','compute','incomplete')}
for line in (root/'fixed.out').read_text().splitlines():
    if line.startswith('ℹ '):
        parts=line.split();
        if len(parts)<3:continue
        summary['tests'][parts[1]]=parts[2]
summary['control']={};
for line in (root/'control.out').read_text().splitlines():
 if line.startswith('ℹ '):
  parts=line.split(); summary['control'][parts[1]]=parts[2]
print(json.dumps(summary))
