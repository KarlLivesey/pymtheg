// SPDX-License-Identifier: MIT
// Scratch-only guard experiment. Does not patch any product source.
import { readFileSync, writeFileSync } from 'node:fs';
const file=process.argv[2]; let source=readFileSync(file,'utf8');
function change(before,after){if(!source.includes(before))throw Error('Missing anchor: '+before.slice(0,60));source=source.replace(before,after);}
source=`import {writeSync as c78write} from 'node:fs';
let c78seen=0;
function c78log(event,details){c78write(2,'c78 '+JSON.stringify({event,...details})+'\\n');}
`+source;
change('const proved = !incompleteConfig &&',`const c78console=found.name==='log' && receiver && ts.isIdentifier(receiver) && receiver.text==='console';
                    const c78allow=process.env.C78_MODE==='lift' || (process.env.C78_MODE==='console' && c78console) || (process.env.C78_MODE==='empty-names' && context.failedNames.size===0);
                    if(context.anyFailed && c78console) {
                      const target=importer.targetOf(declaration,unit,checker);
                      if(c78seen++<20 || process.env.C78_ALL_SITES) c78log('guarded-console',{path,start:found.at?.getStart(file),incompleteConfig,failedNames:[...context.failedNames.keys()].sort(),failedFiles:context.failedFileSummary,missingNode,hasNode:globals.hasNode,expectsNode:globals.expectsNode,otherGlobals:[...globals.otherGlobals].sort(),unit:{ecosystem:unit.ecosystem,unit:unit.unit},target:target??null,declaration:{file:source.fileName.startsWith(LIB_ROOT+'/')?'compiler/'+source.fileName.slice(LIB_ROOT.length+1):source.fileName.slice(1),kind:ts.SyntaxKind[declaration.kind]}});
                    }
                    const proved =
                        !incompleteConfig &&`);
change('!context.anyFailed &&\n                                (importer.targetOf', '(!context.anyFailed || c78allow) &&\n                                (importer.targetOf');
writeFileSync(file,source);
