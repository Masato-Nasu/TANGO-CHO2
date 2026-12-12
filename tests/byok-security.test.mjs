import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source = path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
test('real active Responses helper uses only fixed HTTPS, no redirects, no credentials/cache/referrer, and hides raw upstream errors',async()=>{
 const calls=[];
 const fake=vm.createContext({window:{addEventListener(){}},navigator:{},AbortController,setTimeout,clearTimeout,
 getOpenAiApiKey:()=> 'fixture-key',getOpenAiModel:()=> 'gpt-5-mini',ensureAiSettingsLoaded:async()=>{},
 fetch:async(url,init)=>{calls.push({url,init});return new Response(JSON.stringify({error:{message:'fixture-key PRIVATE_UPSTREAM'}}),{status:400});}});
 vm.runInContext(source('api-response-fix.js'),fake);
 await assert.rejects(fake.window.callOpenAiJson({instruction:'fixture',input:'private'}),e=>!e.message.includes('fixture-key')&&!e.message.includes('PRIVATE_UPSTREAM'));
 assert.equal(calls.length,1);
 assert.equal(calls[0].url,'https://api.openai.com/v1/responses');
 const init=calls[0].init;
 assert.equal(init.redirect,'error');assert.equal(init.credentials,'omit');assert.equal(init.cache,'no-store');assert.equal(init.referrerPolicy,'no-referrer');
 assert.equal(JSON.parse(init.body).store,false);
 assert.equal(JSON.parse(init.body).model,"gpt-6-luna");
 assert.equal(JSON.parse(init.body).reasoning.effort,"none");
 fake.fetch=async()=>new Response(JSON.stringify({status:'failed',error:{message:'PRIVATE_UPSTREAM'}}));
 await assert.rejects(fake.window.callOpenAiJson({instruction:'fixture',input:'private'}),e=>!e.message.includes('PRIVATE_UPSTREAM'));
 fake.fetch=async()=>new Response(JSON.stringify({output:[{content:[{text:'{"ok":true}'}]}]}));
 assert.equal((await fake.window.callOpenAiJson({instruction:'fixture',input:'private'})).ok,true);
});
test('base helper and public cache generation use matching security options',()=>{
 const src=source('script.js'),html=source('index.html'),sw=source('service-worker.js');
 assert.match(src,/redirect: "error",\s*credentials: "omit",\s*cache: "no-store",\s*referrerPolicy: "no-referrer"/);
 assert.match(html,/service-worker\.js\?v=0\.42\.11/);
 for(const p of ['script.js?v=48.0.13','api-response-fix.js?v=48.0.10','tangocho2-notifications.js?v=0.4.3','tangocho2-backup.js?v=0.13.1']){assert(html.includes(p));assert(sw.includes(p));}
});
test('service worker ignores authenticated, cross-app, unknown and non-GET requests; does not cache private responses',async()=>{
 const handlers={},writes=[],cache={match:async()=>undefined,put:async(...args)=>writes.push(args)};
 const scope='https://masato-nasu.github.io/TANGO-CHO2/';
 let response=new Response('ok');
 const ctx=vm.createContext({URL,Response,fetch:async()=>response,caches:{open:async()=>cache},self:{location:{origin:new URL(scope).origin},registration:{scope},addEventListener:(name,cb)=>handlers[name]=cb}});
 vm.runInContext(source('service-worker.js'),ctx);
 function dispatch(url,options){let promise;handlers.fetch({request:new Request(url,options),respondWith:p=>promise=p});return promise;}
 for(const [url,opts] of [[scope+'script.js?v=48.0.13',{headers:{Authorization:'Bearer fixture'}}],['https://masato-nasu.github.io/OTHER/file.js',{}],[scope+'not-public.json',{}],[scope+'script.js?v=48.0.13',{method:'POST'}]])assert.equal(dispatch(url,opts),undefined);
 response=new Response('private',{headers:{'Cache-Control':'private, no-store'}});await dispatch(scope+'script.js?v=48.0.13',{});assert.equal(writes.length,0);
 response=new Response('public');await dispatch(scope+'script.js?v=48.0.13',{});assert.equal(writes.length,1);
});
test('notification client validates stored endpoint before attaching token and rejects redirects',async()=>{
 const src=source('tangocho2-notifications.js');const urlFn=src.match(/  function serviceUrl\(raw\)\{[^\n]+\}/)[0];const fn=src.slice(src.indexOf('  async function api('),src.indexOf('  function recoverRegistration'));
 const calls=[],state={server:'https://example.workers.dev',token:'fixture-token'};
 const ctx=vm.createContext({URL,AbortSignal,Response,state,fetch:async(url,init)=>{calls.push({url,init});return Response.json({ok:true})}});
 const call=vm.runInContext(urlFn+'\n'+fn+'\napi',ctx);
 await call('/subscriptions/fixture-id/test',{method:'POST',auth:true});assert.equal(calls.length,1);
 assert.equal(calls[0].init.redirect,'error');assert.equal(calls[0].init.credentials,'omit');assert.equal(calls[0].init.cache,'no-store');assert.equal(calls[0].init.referrerPolicy,'no-referrer');
 for(const bad of ['https://evil.invalid','https://example.workers.dev/extra','http://example.workers.dev','https://user@example.workers.dev']){state.server=bad;await assert.rejects(call('/subscriptions/fixture-id/test',{method:'POST',auth:true}));}
 assert.equal(calls.length,1);
});

test('retired saved default migrates without overriding custom models',()=>{
 const src=source('script.js');
 const ctx=vm.createContext({});
 const normalize=vm.runInContext(src.match(/const DEFAULT_OPENAI_MODEL = [^;]+;/)[0]+'\n'+src.match(/function normalizeOpenAiModel\(value\) \{[\s\S]*?\n\}/)[0]+'\nnormalizeOpenAiModel',ctx);
 for(const model of ['', 'gpt-5-mini','gpt-5-mini-2025-08-07'])assert.equal(normalize(model),'gpt-6-luna');
 assert.equal(normalize('gpt-6.1-terra'),'gpt-6.1-terra');
 assert.match(src,/normalizeOpenAiModel\(raw\?\.model\)/);
});
