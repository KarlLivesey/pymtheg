// SPDX-License-Identifier: MIT
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { declaredGlobalNames, syntaxFailure } from '../../dist/graph/languages/typescript/project.js';
const root=process.argv[2];
const db=new DatabaseSync(process.argv[4]??join(root,'.pymtheg/rebuildable/graph.sqlite'),{readOnly:true});
const failed=db.prepare('SELECT body FROM graph_files WHERE status=? ORDER BY path').all('failed').map(row=>{
 const f=JSON.parse(row.body); const source=ts.createSourceFile('/'+f.path,f.text,ts.ScriptTarget.Latest,true);
 return {path:f.path,text:f.text,diagnostics:f.result.diagnostics,loadedBy:f.result.data?.loadedBy,parserModule:ts.isExternalModule(source),globalNames:declaredGlobalNames(f.path,f.text),syntaxGlobalNames:syntaxFailure(f.path,f.text)?.names??null};
});
const rows=db.prepare("SELECT body,resolution FROM graph_links WHERE module='typescript' AND kind='calls' AND json_extract(body,'$.targetName')='console.log'").all().map(r=>({...JSON.parse(r.body),resolution:r.resolution}));
const categories={}; for(const r of rows){const k=r.resolution+':'+(r.data?.reason??'');categories[k]=(categories[k]??0)+1;}
const byFile={}; for(const r of rows) if(r.data?.reason==='external')byFile[r.file]=(byFile[r.file]??0)+1;
const output={pin:'c728cb2481bc0ef4cc29f59c5a3df2ca01f8e5c1',failed,consoleLog:{total:rows.length,categories,externalFiles:Object.keys(byFile).length,samples:rows.filter(r=>r.data?.reason==='external').slice(0,8).map(({file,range,data})=>({file,range,data})),byFile}};
writeFileSync(process.argv[3],JSON.stringify(output,null,2)+'\n');
console.log(JSON.stringify({failed,consoleLog:{...output.consoleLog,byFile:undefined}},null,2));
db.close();
