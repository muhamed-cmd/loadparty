import http from 'node:http';
const run={id:'stub',slug:'stub',status:'completed',verdict:'pass'};
const summary={sessions:4,requests:20,requestFailureRate:0,lcpMobile:{p75:1200,count:2},ttfb:{p95:200,count:4},coverage:{complete:true}};
http.createServer((req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url!=='/health' && req.headers.authorization!=='Bearer synthetic-fixture-only') res.statusCode=401;
  res.end(JSON.stringify({run,report:{run,summary}}));
}).listen(4597,'127.0.0.1');
