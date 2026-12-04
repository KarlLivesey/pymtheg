// SPDX-License-Identifier: MIT
// Scratch-only instrumentation of a freshly compiled diagnostic copy.
import { readFileSync, writeFileSync } from "node:fs";
const path = process.argv[2];
let source = readFileSync(path, "utf8");
function replace(before, after) {
  if (!source.includes(before)) throw new Error(`Missing instrumentation anchor: ${before.slice(0, 80)}`);
  source = source.replace(before, after);
}
source = `import {writeSync as c76write} from "node:fs";
import v8 from "node:v8";
function c76log(event, details={}) { c76write(2, 'c76 '+JSON.stringify({event,...details,heapMiB:Math.round(process.memoryUsage().heapUsed/1048576)})+'\\n'); }
let c76files=0, c76ops=0;
` + source;
replace("if (built++ > 0)\n            replaceHost();", "if (built++ > 0) { if(process.env.C76_FRESH_LIB) { releaseLibraryFiles(); c76log('library-cache-cleared'); } replaceHost(); }");
replace("const program = ts.createProgram({", "c76log('program-start',{roots:roots().length}); const program = ts.createProgram({");
replace("const checker = attributed(program.getTypeChecker(), hooks.checkerFault);", "const checker = attributed(program.getTypeChecker(), hooks.checkerFault); c76log('checker-ready',{loaded:program.getSourceFiles().length});");
replace("const warm = (node) => {", `const index=++c76files; c76log('file-start',{index,path});
            const query=(kind,node,fn)=>{
              const detail=process.env.C76_DETAIL===path;
              const op=++c76ops;
              if(detail) c76log('query-start',{index,path,op,kind,pos:node.pos,end:node.end});
              const thisParam=kind==='return' && ts.isMethodDeclaration(node) ? node.parameters[0] : undefined;
              const owner=node.parent?.parent;
              const typeofThis=thisParam && thisParam.name.kind===ts.SyntaxKind.Identifier && thisParam.name.text==='this' && thisParam.type && ts.isIntersectionTypeNode(thisParam.type) && owner && ts.isVariableDeclaration(owner) && ts.isIdentifier(owner.name) && thisParam.type.types.some(t=>ts.isTypeQueryNode(t) && ts.isIdentifier(t.exprName));
              if(process.env.C76_DEFER_TYPEOF_THIS && typeofThis) { c76log('query-deferred',{index,path,op,kind,pos:node.pos,end:node.end}); return undefined; }
              const result=fn();
              if(detail) c76log('query-end',{op});
              return result;
            };
            const warm = (node) => {`);
replace("checker.getTypeAtLocation(node.name);", "query('type',node,()=>checker.getTypeAtLocation(node.name));");
replace("const signature = checker.getSignatureFromDeclaration(node);", "const signature = query('signature',node,()=>checker.getSignatureFromDeclaration(node));");
replace("checker.getReturnTypeOfSignature(signature);", "query('return',node,()=>checker.getReturnTypeOfSignature(signature));");
replace("warmed.add(path);", "warmed.add(path); c76log('file-end',{index,path,ops:c76ops,types:checker.getTypeCount(),instantiations:checker.getInstantiationCount(),relations:checker.getRelationCacheSizes()});");
replace("if (failedWarm === undefined)\n            return compiled;", "if (failedWarm === undefined) { c76log('warm-complete'); if(process.env.C76_STOP) process.exit(76); return compiled; }");
replace("for (const group of model.groups)\n                    analyzeGroup(group);", "const largest=[...model.groups].sort((a,b)=>b.roots.length-a.roots.length)[0]; c76log('largest',{groups:model.groups.length,roots:largest.roots.length,config:largest.config}); if(process.env.C76_ALL_GROUPS) { for(const group of model.groups) analyzeGroup(group); } else analyzeGroup(largest);");
writeFileSync(path,source);
