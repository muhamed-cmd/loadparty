import {readFileSync} from 'node:fs';
import {accept} from './soak-policy.mjs';
const result=accept(JSON.parse(readFileSync(process.argv[2],'utf8')));
console.log(JSON.stringify(result));
if(!result.accepted)process.exitCode=1;
