import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {createECDH,randomBytes} from 'node:crypto';
import webpush from 'web-push';

test('Cloudflare workerd runtime with production compatibility date: encrypted push and redirect refusal',{timeout:120000},async()=>{
 const dir=dirname(fileURLToPath(import.meta.url)),temp=mkdtempSync(join(tmpdir(),'tc2-runtime-'));
 let child,logs='';
 try{
  const config=join(temp,'wrangler.json');
  writeFileSync(config,JSON.stringify({name:'tc2-runtime-probe',main:join(dir,'runtime-probe.mjs'),compatibility_date:'2026-11-04',compatibility_flags:['nodejs_compat']}));
  const server=createServer();
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  child=spawn(process.execPath,[join(dir,'node_modules/wrangler/bin/wrangler.js'),'dev','--local','--config',config,'--ip','127.0.0.1','--port',String(port),'--persist-to',join(temp,'state')],{cwd:temp,detached:process.platform!=='win32',stdio:['ignore','pipe','pipe'],env:{...process.env,CI:'true',WRANGLER_SEND_METRICS:'false'}});
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{logs=(logs+chunk.toString()).slice(-12000);});
  const url='http://127.0.0.1:'+port+'/';
  const key=createECDH('prime256v1');key.generateKeys();
  const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/synthetic-test',keys:{p256dh:key.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}};
  const keys=webpush.generateVAPIDKeys();
  const probe=async status=>await(await fetch(url,{method:'POST',body:JSON.stringify({subscription,keys,status}),signal:AbortSignal.timeout(5000)})).json();
  let first,ready=false;
  for(let i=0;i<100;i++){
   if(child.exitCode!==null)throw new Error('Local worker exited: '+logs);
   try{first=await probe(201);ready=true;break;}catch{await delay(500);}
  }
  assert(ready,'Local worker did not become ready: '+logs);
  assert.deepEqual(first,{ok:true,calls:1,status:201});
  for(const status of [301,302,303,307,308])assert.deepEqual(await probe(status),{ok:false,calls:1,redirectRejected:true});
  assert.deepEqual(await probe(503),{ok:false,calls:1,status:503});
 }finally{
  if(child&&child.exitCode===null){try{if(process.platform==='win32')child.kill();else process.kill(-child.pid,'SIGTERM');}catch{}await Promise.race([new Promise(resolve=>child.once('exit',resolve)),delay(2000)]);}
  rmSync(temp,{recursive:true,force:true});
 }
});
