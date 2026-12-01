// Emit only public corpus-relative fields; retain raw records in scratch.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const root=process.argv[2];
const read=p=>JSON.parse(readFileSync(join(root,p)));
const cold=read('route/cold.json'),warm=read('route/warm.json'),baseline=read('cold.json');
const key=r=>JSON.stringify([r.file,r.kind,r.range.start,r.range.end]);
const warmBy=new Map(warm.map(r=>[r.id,r])),sourceBy=new Map(baseline.map(r=>[key(r),r]));
const inputCold=read('route/cold-input.json'),inputWarm=read('route/warm-input.json');
const analyzedCold=read('route/cold-analyzed.json'),analyzedWarm=read('route/warm-analyzed.json');
const fs=x=>Array.isArray(x)?x:x.files;
const get=(files,row)=>fs(files).find(f=>f.path===row.file).result.links.find(l=>l.kind===row.kind&&l.range.start===row.range.start&&l.range.end===row.range.end);
const hash=s=>createHash('sha256').update(s).digest('hex');
const reduced=r=>({resolution:r.resolution,libraries:r.libraries?.map(({ecosystem,unit,symbol,evidence})=>({ecosystem,unit,symbol,evidence})),blocked:r.data?.blocked,uncertainty:r.data?.uncertainty,hasOffer:!!r.data?.toolchainLibrary,outcome:r.data?.toolchainOutcome});
const changes=cold.flatMap(c=>{
 const w=warmBy.get(c.id); if(JSON.stringify(c.libraries)===JSON.stringify(w?.libraries))return [];
 const a=get(analyzedCold,c),b=get(analyzedWarm,c);
 return [{file:c.file,kind:c.kind,name:c.targetName,range:c.range,sourceOnly:reduced(sourceBy.get(key(c))),cold:reduced(c),warm:reduced(w),analysisByteEqual:JSON.stringify(a)===JSON.stringify(b),parsedBlocked:get(inputCold,c).data.blocked,storedInputBlocked:get(inputWarm,c).data.blocked,analyzedBlocked:[a.data.blocked,b.data.blocked],analyzedOfferClears:[a.data.toolchainLibrary?.clears,b.data.toolchainLibrary?.clears]}];
});
const logs=readFileSync(join(root,'route.log'),'utf8').trim().split('\n').map(JSON.parse);
console.log(JSON.stringify({base:'3e4067df',rows:[cold.length,warm.length],route:logs,changedSites:changes.length,changes},null,2));
