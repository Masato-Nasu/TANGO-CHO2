import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createECDH,randomBytes} from 'node:crypto';
import {Miniflare} from 'miniflare';
import webpush from 'web-push';

test('Cloudflare workerd runtime with production compatibility date: encrypted push and redirect refusal', {timeout:120000}, async()=>{
 const dir=dirname(fileURLToPath(import.meta.url));
 const temp=mkdtempSync(join(tmpdir(),'tc2-runtime-'));
 let mf;
 try{
  const config=join(temp,'wrangler.json');
  const out=join(temp,'bundle');
  writeFileSync(config,JSON.stringify({name:'tc2-runtime-probe',main:join(dir,'runtime-probe.mjs'),compatibility_date:'2026-11-04',compatibility_flags:['nodejs_compat']}));
  const result=spawnSync(process.execPath,[join(dir,'node_modules/wrangler/bin/wrangler.js'),'deploy','--dry-run','--config',config,'--outdir',out],{encoding:'utf8',env:{...process.env,WRANGLER_SEND_METRICS:'false'},timeout:60000});
  assert.equal(result.status,0,result.stderr||result.stdout);
  const scripts=readdirSync(out).filter(p=>/\.(?:js|mjs)$/.test(p));
  assert.equal(scripts.length,1);
  mf=new Miniflare({workers:[{name:'tc2-runtime-probe',modules:true,scriptPath:join(out,scripts[0]),compatibilityDate:'2026-11-04',compatibilityFlags:['nodejs_compat']}]});
  const key=createECDH('prime256v1');key.generateKeys();
  const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/synthetic-test',keys:{p256dh:key.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}};
  const keys=webpush.generateVAPIDKeys();
  const probe=async status=>await(await mf.dispatchFetch('https://local.test/',{method:'POST',body:JSON.stringify({subscription,keys,status})})).json();
  assert.deepEqual(await probe(201),{ok:true,calls:1,status:201});
  for(const status of [301,302,303,307,308])assert.deepEqual(await probe(status),{ok:false,calls:1,redirectRejected:true});
  assert.deepEqual(await probe(503),{ok:false,calls:1,status:503});
 }finally{if(mf)await mf.dispose();rmSync(temp,{recursive:true,force:true});}
});
