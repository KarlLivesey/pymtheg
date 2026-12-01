// Compare complete persisted graphs, with fixed project identity and original sites.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import ts from 'typescript';
const root=process.argv[2];
const db=new DatabaseSync(join(root,'baseline/graph.sqlite'),{readOnly:true});
for(const [alias,path] of [['bc','baseline/cold.sqlite'],['cw','candidate-final/graph.sqlite'],['cc','candidate-final/cold.sqlite']])db.prepare(`ATTACH DATABASE ? AS ${alias}`).run(join(root,path));
const tables=['graph_meta','graph_files','graph_parse_failures','graph_contexts','graph_symbols','graph_links','graph_candidates','graph_library_targets'];
const except=(a,b,t)=>db.prepare(`SELECT count(*) n FROM (SELECT * FROM ${a}.${t} EXCEPT SELECT * FROM ${b}.${t})`).get().n;
const warm={};
for(const table of tables){warm[table]={base:except('main','bc',table)+except('bc','main',table),candidate:except('cw','cc',table)+except('cc','cw',table)};assert.equal(warm[table].base,0,table+' baseline warm');assert.equal(warm[table].candidate,0,table+' candidate warm');}
const unchanged={};
for(const table of ['graph_meta','graph_parse_failures','graph_contexts','graph_symbols','graph_candidates']){unchanged[table]=except('main','cw',table)+except('cw','main',table);assert.equal(unchanged[table],0,table);}
assert.equal(db.prepare('SELECT count(*) n FROM main.graph_links b LEFT JOIN cw.graph_links c ON b.id=c.id WHERE c.id IS NULL').get().n,0);
assert.equal(db.prepare('SELECT count(*) n FROM cw.graph_links c LEFT JOIN main.graph_links b ON b.id=c.id WHERE b.id IS NULL').get().n,0);
const changes=db.prepare('SELECT b.id,b.file,b.body before,c.body after,b.resolution old,c.resolution new FROM main.graph_links b JOIN cw.graph_links c ON b.id=c.id WHERE b.body<>c.body OR b.resolution<>c.resolution OR b.source IS NOT c.source OR b.target IS NOT c.target OR b.kind<>c.kind OR b.origin<>c.origin OR b.module<>c.module OR b.file<>c.file').all();
const syntaxCache=new Map();
function site(file,range){let parsed=syntaxCache.get(file);if(!parsed){const text=JSON.parse(db.prepare('SELECT body FROM main.graph_files WHERE path=?').get(file).body).text;const sf=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true);const sites=new Map();function visit(n){if(ts.isCallExpression(n)&&!n.questionDotToken&&ts.isParenthesizedExpression(n.expression)){let e=n.expression;while(ts.isParenthesizedExpression(e))e=e.expression;if(ts.isBinaryExpression(e)&&e.operatorToken.kind===ts.SyntaxKind.CommaToken&&ts.isNumericLiteral(e.left)&&e.left.getText(sf)==='0'&&ts.isPropertyAccessExpression(e.right)&&!e.right.questionDotToken)sites.set(`${n.expression.getStart(sf)}:${n.expression.end}`,e.right.getText(sf));}ts.forEachChild(n,visit);}visit(sf);parsed=sites;syntaxCache.set(file,parsed);}return parsed.get(`${range.start}:${range.end}`);}
const kinds={},members={},changedIds=new Set();let gains=0;
for(const row of changes){const b=JSON.parse(row.before),c=JSON.parse(row.after);const member=site(row.file,b.range);assert.ok(member,'unrelated syntax changed: '+row.file);assert.deepEqual(c.range,b.range);assert.equal(c.targetName,b.targetName);assert.equal(c.targetName,'(expression)');assert.equal(b.kind,'calls');assert.equal(row.old,'unresolved');assert.equal(b.id,c.id);assert.equal(b.file,c.file);assert.equal(b.sourceId,c.sourceId);changedIds.add(row.id);const key=`${row.old}:${b.data?.reason}->${row.new}:${c.data?.reason}`;kinds[key]=(kinds[key]??0)+1;members[member]=(members[member]??0)+1;if(row.new==='library')gains++;else assert.equal(row.new,'unresolved');}
// Inspect file parse records separately from stored published links.
let parsedChanged=0;const parseKinds={};
for(const row of db.prepare('SELECT b.path,b.body before,c.body after FROM main.graph_files b JOIN cw.graph_files c ON b.path=c.path WHERE b.body<>c.body OR b.status<>c.status').iterate()){
 const b=JSON.parse(row.before),c=JSON.parse(row.after),bl=b.result.links,cl=c.result.links;assert.equal(bl.length,cl.length,row.path);delete b.result.links;delete c.result.links;assert.deepEqual(c,b,'unrelated file facts: '+row.path);
 for(let i=0;i<bl.length;i++){if(JSON.stringify(bl[i])===JSON.stringify(cl[i]))continue;const x=bl[i],y=cl[i];assert.ok(site(row.path,x.range),'unrelated parsed syntax: '+row.path);assert.deepEqual(y.range,x.range);assert.equal(y.targetName,x.targetName);assert.equal(y.kind,x.kind);parsedChanged++;const key=`${x.data?.reason}->${y.data?.reason}`;parseKinds[key]=(parseKinds[key]??0)+1;}
}
assert.equal(except('main','cw','graph_library_targets'),0,'old library rows lost');
const newLibraries=db.prepare('SELECT * FROM (SELECT * FROM cw.graph_library_targets EXCEPT SELECT * FROM main.graph_library_targets)').all();assert.equal(newLibraries.length,gains);for(const r of newLibraries){assert.ok(changedIds.has(r.link));assert.equal(r.role,'target');assert.equal(r.unit,'react');assert.ok(['jsx','jsxs'].includes(r.symbol));}
assert.equal(gains,14861);
const level2=alias=>db.prepare(`SELECT count(*) n FROM ${alias}.graph_links l WHERE l.resolution='resolved' OR (l.resolution='library' AND EXISTS(SELECT 1 FROM ${alias}.graph_library_targets t WHERE t.link=l.id AND t.role='target' AND t.symbol IS NOT NULL))`).get().n;
const result={pin:'63c1adaf0e2713bf772f07356c568441f310ad46',projectId:'c88-material-ui',links:db.prepare('SELECT count(*) n FROM graph_links').get().n,changedPublishedRows:changes.length,gains,kinds,members,parsedChanged,parseKinds,unchangedTables:unchanged,coldWarmDifferences:warm,priorLibraryRowsPreserved:true,storedDefiniteLevel2:{before:level2('main'),after:level2('cw')},mergedGlobalAmbiguities:db.prepare("SELECT count(*) n FROM graph_links WHERE resolution='ambiguous' AND json_extract(body,'$.data.mergedGlobal')=1").get().n,failures:db.prepare('SELECT path FROM graph_parse_failures').all().map(r=>r.path)};
writeFileSync(join(root,'audit.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));db.close();
