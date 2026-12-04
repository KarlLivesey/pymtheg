// SPDX-License-Identifier: MIT
// Check experimental controls through the production snapshot-only host.
import ts from 'typescript';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { DependencyInputs } from '../../dist/graph/dependency-inputs.js';
import { projectModel, releaseLibraryFiles, fromVirtual } from '../../dist/graph/languages/typescript/project.js';
const names=['clean','readable-global-augmentation','repaired-nested-global-module','ambient-runtime-global','ambient-runtime-repaired-augmentation','repaired-nested-script-binding'];
const records=[];
for(const name of names){
 const root=join(process.env.PYM_SCRATCH,'fixtures',name);
 const files=readdirSync(join(root,'src')).map(n=>({path:'src/'+n,text:readFileSync(join(root,'src',n),'utf8')}));
 const contexts=['package.json','tsconfig.json'].map(path=>({path,text:readFileSync(join(root,path),'utf8')}));
 const model=projectModel(files,contexts,new DependencyInputs(root,'typescript'));
 const groups=[];
 for(const group of model.groups){
  const program=ts.createProgram({rootNames:group.roots,options:group.options,host:model.host(group)});
  const checker=program.getTypeChecker();
  const source=program.getSourceFile('/src/use.ts');
  const localPath=s=>fromVirtual(s.fileName)??'compiler/'+basename(s.fileName);
  const consoleSymbol=checker.resolveName('console',source,ts.SymbolFlags.Value,false);
  const consoleType=consoleSymbol&&checker.getTypeOfSymbolAtLocation(consoleSymbol,source);
  const log=consoleType&&checker.getPropertyOfType(consoleType,'log');
  const diagnostics=ts.getPreEmitDiagnostics(program).map(d=>({file:d.file?localPath(d.file):undefined,code:d.code,message:ts.flattenDiagnosticMessageText(d.messageText,' ')}));
  groups.push({nodeDeclarations:program.getSourceFiles().some(s=>s.fileName.endsWith('/node_modules/@types/node/index.d.ts')),domDeclarations:program.getSourceFiles().some(s=>s.fileName.endsWith('/lib.dom.d.ts')),logDeclarations:(log?.declarations??[]).map(d=>({file:localPath(d.getSourceFile()),text:d.getText()})),diagnostics});
 }
 records.push({case:name,groups});releaseLibraryFiles();
}
writeFileSync(process.argv[2],JSON.stringify(records,null,2)+'\n');
console.log(JSON.stringify(records.map(r=>({case:r.case,groups:r.groups.map(g=>({nodeDeclarations:g.nodeDeclarations,domDeclarations:g.domDeclarations,logDeclarations:g.logDeclarations,diagnosticCodes:g.diagnostics.map(d=>d.code)}))})),null,2));
