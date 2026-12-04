// SPDX-License-Identifier: MIT
// Run only against a private scratch copy of the installed compiler package.
import { readFileSync, writeFileSync } from 'node:fs';
const file=process.argv[2];
let text=readFileSync(file,'utf8');
const before='    typeCount++;\n    result.id = typeCount;';
if(!text.includes(before))throw new Error('Compiler anchor absent');
text=text.replace(before,`    typeCount++;
    if(typeCount%50000===0) require('node:fs').writeSync(2,'c76-compiler '+JSON.stringify({types:typeCount,instantiations:totalInstantiationCount,unions:unionTypes.size,intersections:intersectionTypes.size,tuples:tupleTypes.size,symbolLinkSlots:symbolLinks.length,nodeLinkSlots:nodeLinks.length,relations:checker.getRelationCacheSizes(),heapMiB:Math.round(process.memoryUsage().heapUsed/1048576)})+'\\n');
    result.id = typeCount;`);
writeFileSync(file,text);
