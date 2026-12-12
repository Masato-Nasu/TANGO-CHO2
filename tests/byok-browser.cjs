const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const root=path.resolve(__dirname,'..'),prefix='/TANGO-CHO2/';
const mime={'.js':'application/javascript','.css':'text/css','.html':'text/html','.json':'application/json','.svg':'image/svg+xml','.txt':'text/plain','.png':'image/png'};
const fixture='test-only-fixture-key';
async function waitForServiceWorker(page,url){
 const cacheName='tango-cho2-cache-v0.42.10';
 const deadline=Date.now()+30000;
 while(Date.now()<deadline){
  const ready=await page.evaluate(async({cacheName,url})=>{
   const reg=await navigator.serviceWorker.getRegistration();
   const controller=navigator.serviceWorker.controller;
   if(reg?.active?.state!=='activated'||!controller?.scriptURL.endsWith('service-worker.js?v=0.42.10'))return false;
   const cache=await caches.open(cacheName);
   return (await cache.keys()).some(request=>request.url===url+'index.html');
  },{cacheName,url});
  if(ready)return cacheName;
  // Playwright 1.56.1 treats an async waitForFunction predicate as a truthy Promise.
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 assert.fail('The Service Worker did not activate and precache the app shell.');
}
(async()=>{
 const server=http.createServer((req,res)=>{
  let p=new URL(req.url,'http://localhost').pathname;
  if(!p.startsWith(prefix)){res.writeHead(404);return res.end();}
  p=p.slice(prefix.length)||'index.html';
  if(p==='private.json'){res.setHeader('Cache-Control','private, no-store');return res.end('PRIVATE_FIXTURE');}
  if(p.includes('..')){res.writeHead(404);return res.end();}
  try{const f=path.join(root,p);res.setHeader('Content-Type',mime[path.extname(f)]||'application/octet-stream');res.end(fs.readFileSync(f));}
  catch{res.writeHead(404);res.end();}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port,url=origin+prefix;
 let browser;
 try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE_PATH||undefined,args:['--no-sandbox','--disable-gpu','--no-zygote']});
  const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
  const page=await context.newPage(),calls=[],errors=[];let mode='ok',redirectTargets=0;
  page.on('pageerror',e=>errors.push(e.message));
  await context.route('**/*',async route=>{
   const req=route.request(),target=req.url();
   if(target.startsWith(origin+'/'))return route.continue();
   if(target.startsWith('https://example.invalid/')){redirectTargets++;return route.abort();}
   if(target==='https://api.openai.com/v1/responses'){
    const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'POST, OPTIONS','Content-Type':'application/json'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    calls.push({headers:await req.allHeaders(),body:req.postDataJSON()});
    if(mode==='redirect')return route.fulfill({status:302,headers:{...headers,Location:'https://example.invalid/forbidden'}});
    if(mode==='error')return route.fulfill({status:400,headers,body:JSON.stringify({error:{message:fixture+' PRIVATE_UPSTREAM'}})});
    return route.fulfill({status:200,headers,body:JSON.stringify({output:[{content:[{type:'output_text',text:'{"ok":true}'}]}]})});
   }
   return route.abort();
  });
  await page.addInitScript(key=>{
   if(!localStorage.getItem('tangoCho2Words'))localStorage.setItem('tangoCho2Words',JSON.stringify([{id:'1',word:'accountable',meaning:'責任がある',status:'fuzzy'}]));
   if(!localStorage.getItem('tangoCho2SecurityFixture')){localStorage.setItem('tangoChoOpenAiApiKey',key);localStorage.setItem('tangoChoOpenAiModel','gpt-5-mini');localStorage.setItem('tangoCho2SecurityFixture','1');}
  },fixture);
  await page.goto(url);
  await page.waitForFunction(()=>!document.documentElement.hasAttribute('data-tc2-boot'));
  await page.waitForFunction(()=>document.getElementById('openAiApiKey')?.value==='test-only-fixture-key');
  const initial=await page.evaluate(()=>localStorage.getItem('tangoCho2Words'));
  const call=()=>page.evaluate(async()=>{try{return await callOpenAiJson({instruction:'Return JSON',input:'test',responseSchema:{type:'object',properties:{ok:{type:'boolean'}},required:['ok'],additionalProperties:false}})}catch(e){return {error:e.message}}});
  assert.deepEqual(await call(),{ok:true});
  assert.equal(calls.length,1);assert.equal(calls[0].headers.authorization,'Bearer '+fixture);
  assert.equal(calls[0].headers.referer,undefined);assert.equal(calls[0].body.store,false);assert.equal(calls[0].body.model,'gpt-6-luna');assert.equal(calls[0].body.reasoning.effort,'none');assert.equal(calls[0].body.text.format.strict,true);
  mode='redirect';assert.equal(typeof (await call()).error,'string');assert.equal(redirectTargets,0);
  mode='error';const error=await call();assert.equal(typeof error.error,'string');assert(!error.error.includes(fixture));assert(!error.error.includes('PRIVATE_UPSTREAM'));
  assert.equal(await page.evaluate(()=>localStorage.getItem('tangoCho2Words')),initial);
  const downloadPromise=page.waitForEvent('download');await page.evaluate(()=>document.getElementById('exportJsonBtn').click());const download=await downloadPromise;
  const exported=JSON.parse(fs.readFileSync(await download.path(),'utf8'));assert.equal(exported.words[0].word,'accountable');assert(!JSON.stringify(exported).includes(fixture));
  assert.deepEqual(errors,[]);await context.close();
  console.log('PASS: current app, strict Responses schema, redirect refused, raw error hidden, existing key and vocabulary retained, backup excludes key');
  const offline=await browser.newContext({serviceWorkers:'allow'});
  await offline.route(/^https:\/\//,r=>r.abort());
  const p=await offline.newPage();p.on('console',m=>{if(m.type()==='error')console.log('OFFLINE_FIXTURE_CONSOLE',m.text().slice(0,200));});p.on('requestfailed',r=>console.log('OFFLINE_FIXTURE_REQUEST_FAILED',new URL(r.url()).pathname,r.failure()?.errorText));await p.goto(url);
  const cacheName=await waitForServiceWorker(p,url);
  assert.equal(await p.evaluate(()=>fetch('private.json',{headers:{Authorization:'Bearer fixture'}}).then(r=>r.text())),'PRIVATE_FIXTURE');
  assert.equal(await p.evaluate(()=>fetch('private.json').then(r=>r.text())),'PRIVATE_FIXTURE');
  const keys=await p.evaluate(async name=>{const c=await caches.open(name);return (await c.keys()).map(r=>r.url);},cacheName);
  assert(!keys.some(k=>k.includes('private.json')));
  assert(keys.some(k=>k===url+'index.html'), 'Missing canonical shell; local fixture cache paths: '+keys.map(k=>new URL(k).pathname).join(', '));assert(keys.some(k=>k===url));
  await offline.setOffline(true);await p.goto(url);await p.waitForFunction(()=>!document.documentElement.hasAttribute('data-tc2-boot'));assert.equal(await p.title(),'TANGO-CHO2');
  await offline.close();
  console.log('PASS: real PWA cache excludes private requests; current app opens offline');
 }finally{if(browser)await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exit(1)});
