// Startup instrumentation for the built CLI. Replaces TCP listening with a counting stub.
// Run in a clean checkout after the build with node --require ./audit-serve.cjs dist/cli.js serve
const http=require('node:http');
process.env.PORT='4310'; process.env.HOST='127.0.0.1';process.env.PROBE_LOCAL='false';process.env.DATABASE_PATH=':memory:';
process.env.DATA_DIR=require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'lp-serve-'));
let n=0;
http.Server.prototype.listen=function(){n++;this.address=()=>({port:4310,address:'127.0.0.1',family:'IPv4'});process.nextTick(()=>this.emit('listening'));return this;};
process.on('beforeExit',()=>{console.log('Observed listen calls = '+n+' (expected 1)');if(n!==1)process.exitCode=1;});
