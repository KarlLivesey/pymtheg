import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const [dir,out]=process.argv.slice(2);
const read=p=>JSON.parse(readFileSync(join(dir,p)));
const cold=read('cold-rows.json'),warm=new Map(read('warm-rows.json').map(r=>[r.id,r]));
const changes=cold.flatMap(c=>{const w=warm.get(c.id);return JSON.stringify(c.libraries)===JSON.stringify(w?.libraries)?[]:[{cold:c,warm:w}];});
const output={coldRows:cold.length,warmRows:warm.size,changes};
writeFileSync(out,JSON.stringify(output,null,2));
console.log(JSON.stringify({coldRows:cold.length,warmRows:warm.size,changes:changes.length,first:changes[0]}));
