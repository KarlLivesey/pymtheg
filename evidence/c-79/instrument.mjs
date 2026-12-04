// SPDX-License-Identifier: MIT
import {readFileSync,writeFileSync} from 'node:fs';
const file=process.argv[2];let text=readFileSync(file,'utf8');
const start=text.indexOf('    function find(');if(start<0)throw Error('Missing find');
let head=text.slice(0,start),s=text.slice(start);
function patch(a,b){if(!s.includes(a))throw Error('Missing anchor');s=s.replace(a,b);}
patch('        if (loc.conditions?.length)', '        counts.calls++; if(counts.calls%100000===0) console.error("c79",JSON.stringify(counts));\n        if (loc.conditions?.length)');
patch('            return cached;', '            counts.memo++; return cached;');
patch('            cycleCuts++;', '            counts.cycle++;');
// Retain the production counter increment as well.
patch('            counts.cycle++;', '            counts.cycle++; cycleCuts++;');
patch('        if (reused) {', '        if (reused) { counts.incomplete++;');
patch('        const revision =', '        counts.compute++;\n        const revision =');
head+='    const counts={calls:0,compute:0,cycle:0,memo:0,incomplete:0};\n    globalThis.__c79=counts;\n';
writeFileSync(file,head+s);
