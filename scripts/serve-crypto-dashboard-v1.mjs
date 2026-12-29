/** Read-only, single-operator local dashboard. Only use via a private SSH tunnel. */
import {createServer} from 'node:http';
import {randomBytes,timingSafeEqual,createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import {readFileSync,realpathSync,lstatSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {readDashboard,createMonitor} from '../src/crypto-dashboard-v1.mjs';

import {makeReader} from './crypto-health-v2.mjs';
const page=readFileSync(new URL('../src/crypto-dashboard-v1.html',import.meta.url),'utf8');
const script=page.split('<script>')[1].split('</script>')[0];
const hash=createHash('sha256').update(script).digest('base64');
export function createDashboardServer(current){
  const key=randomBytes(32).toString('base64url');
  const expected=Buffer.from('Bearer '+key);
  const server=createServer({maxHeaderSize:8192,requestTimeout:10000,headersTimeout:5000},(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',`default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`);
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('X-Frame-Options','DENY');
    const host='127.0.0.1:'+server.address().port;
    const reject=code=>res.writeHead(code).end();
    if(req.headers.host!==host||(req.headers.origin&&req.headers.origin!=='http://'+host))return reject(403);
    if(req.method!=='GET'||req.headers['transfer-encoding']||req.headers['content-length'])return reject(405);
    if(req.url==='/')return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(page);
    if(req.url!=='/api/portfolio')return reject(404);
    const auth=Buffer.from(req.headers.authorization??'');
    if(auth.length!==expected.length||!timingSafeEqual(auth,expected))return reject(401);
    const view=current();
    if(!view||!Number.isFinite(Date.parse(view.checkedAt))||Math.abs(Date.now()-Date.parse(view.checkedAt))>125000)return reject(503);
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(view));
  });
  return {server,key};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    assertPatchedNodeRuntime();
    const {values:v}=parseArgs({strict:true,allowPositionals:false,options:{
      'cycle-dir':{type:'string'},'snapshot-dir':{type:'string'},trial:{type:'string'},health:{type:'string'}}});
    const roots={directory:v['cycle-dir'],snapshotDirectory:v['snapshot-dir']};
    if(v.trial||v.health)Object.assign(roots,{trial:v.trial,health:v.health});
    for(const path of Object.values(roots)){
      if(!path||realpathSync(path)!==path)throw Error();
      const s=lstatSync(path);
      if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&0o077))throw Error();
    }
    if(!process.stdout.isTTY)throw Error();
    let view;
    const poll=createMonitor(roots.trial?makeReader(roots):()=>readDashboard(roots),kind=>console.error('P9_PAPER_EVENT',kind));
    const refresh=()=>{try{view=poll();}catch{view=null;console.error('P9_PAPER_ALERT INSPECTION_FAILED');}};
    const {server,key}=createDashboardServer(()=>view);
    server.on('error',()=>{console.error('Dashboard unavailable. Check the loopback port.');process.exitCode=1;});
    server.listen(roots.trial?9189:9179,'127.0.0.1',()=>{
      refresh();
      setInterval(refresh,60000).unref();
      console.log('Private paper view · keep this link secret · Ctrl+C to stop');
      console.log('http://127.0.0.1:'+server.address().port+'/#'+key);
    });
  }catch{console.error('Use a private terminal, patched Node and two owned private absolute directories.');process.exitCode=1;}
}
