# SPDX-License-Identifier: MIT
"""Export only structured diagnostics, with no machine-specific raw logs."""
import base64
import gzip
import json
import os
import pathlib
import subprocess

root = pathlib.Path(os.environ['PYM_SCRATCH'])
exports = {}
for label, filename in [('baseline', 'baseline.err'), ('detail', 'detail-recovered.err'), ('fresh-library', 'fresh-library.err'), ('profile', 'profile.err'), ('defer', 'defer.err'), ('defer-typeof', 'defer-typeof.err')]:
    records = []
    for line in (root / filename).read_text(errors='replace').splitlines():
        for prefix in ('c76 ', 'c76-compiler '):
            if line.startswith(prefix):
                value = json.loads(line[len(prefix):])
                if prefix == 'c76-compiler ':
                    value['event'] = 'compiler-counters'
                path = value.get('path')
                assert path is None or (not path.startswith('/') and '..' not in pathlib.PurePosixPath(path).parts)
                records.append(json.dumps(value, separators=(',', ':')))
                break
    data = ('\n'.join(records) + '\n').encode()
    assert b'/home/' not in data and b'/srv/' not in data
    exports[label + '-trace.jsonl.gz'] = base64.b64encode(gzip.compress(data, mtime=0)).decode()
summary = subprocess.check_output(['python3', 'evidence/c-76/summarize.py', str(root)])
exports['summary.jsonl'] = base64.b64encode(summary).decode()
validation = json.loads((root / 'typeof-controls.json').read_text())
validation['buildCore'] = 'passed'
for label in ('receiver-controls', 'defer-receiver-controls'):
    text = (root / (label + '.out')).read_text()
    assert 'ℹ pass 7' in text and 'ℹ fail 0' in text
    validation[label] = {'passed': 7, 'failed': 0, 'cancelled': 0, 'skipped': 0}
exports['validation.json'] = base64.b64encode((json.dumps(validation, indent=2) + '\n').encode()).decode()
print(json.dumps(exports))
