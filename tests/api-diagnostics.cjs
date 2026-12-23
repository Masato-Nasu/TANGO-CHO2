const assert = require('node:assert/strict'), vm=require('node:vm'), fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'..','script.js'),'utf8'), fix=fs.readFileSync(path.join(__dirname,'..','api-response-fix.js'),'utf8');
const errFn=source.slice(source.indexOf('function __openAiErrorMessage('),source.indexOf('\nasync function callOpenAiJson'));
(async()=>{
 const secret='sk-fake-test-secret-not-real';
 let model='gpt-6-luna', resp, req, calls=0, listeners={}, navigator={onLine:true,storage:{}};
 const ctx={navigator,document:{addEventListener:(n,f)=>listeners[n]=f},window:{addEventListener(){}}, URL,Date,AbortController,setTimeout,clearTimeout,ensureAiSettingsLoaded:async()=>{},getOpenAiApiKey:()=>secret,getOpenAiModel:()=>model,__parseAiJson:JSON.parse,fetch:async(url,opts)=>{calls++;req={url,opts,body:JSON.parse(opts.body)};return resp()}};
 vm.createContext(ctx);vm.runInContext(errFn+'\n'+fix,ctx);
 const run=opts=>ctx.window.callOpenAiJson({instruction:'Return JSON',input:'Return {"ok":true}',...opts});
 const json=(data,status=200)=>({ok:status>=200&&status<300,status,text:async()=>JSON.stringify(data)});
 resp=()=>json({output:[{content:[{type:'output_text',text:'{"ok":true}'}]}]});
 assert.equal((await run()).ok,true); assert.equal(req.url,'https://api.openai.com/v1/responses');assert.equal(req.body.model,'gpt-6-luna');assert.equal(req.body.reasoning.effort,'none');assert.equal(req.body.store,false);assert.equal(req.opts.redirect,'error');assert.equal(req.opts.credentials,'omit');assert.equal(req.opts.cache,'no-store');assert.equal(req.opts.mode,'cors');
 const schema={type:'object',properties:{ok:{type:'boolean'}},required:['ok'],additionalProperties:false};await run({responseSchema:schema});assert.equal(req.body.text.format.type,'json_schema');assert.equal(req.body.text.format.strict,true);
 for(const [status,code,expect] of [[401,'invalid_api_key','HTTP 401'],[403,'forbidden','HTTP 403'],[404,'model_not_found','HTTP 404'],[429,'insufficient_quota','API残高'],[429,'rate_limit_exceeded','レート制限'],[400,'unsupported_parameter','reasoning.effort'],[503,'server_error','HTTP 503']]){
  resp=()=>json({error:{code,param:'reasoning.effort',message:secret}},status);
  await assert.rejects(run(),e=>e.message.includes(expect)&&!e.message.includes(secret));
 }
 resp=()=>json({error:{code:secret,param:secret,message:secret}},400);await assert.rejects(run(),e=>e.message.includes('HTTP 400')&&!e.message.includes(secret));
 resp=()=>{throw new TypeError(secret)};await assert.rejects(run(),/HTTP応答なし/);
 navigator.onLine=false;await assert.rejects(run(),/OFFLINE/);navigator.onLine=true;
 resp=()=>{throw Object.assign(new Error(secret),{name:'AbortError'})};await assert.rejects(run(),/AI_TIMEOUT/);
 resp=()=>json({status:'incomplete',incomplete_details:{reason:'content_filter'}});let before=calls;await assert.rejects(run(),/安全確認/);assert.equal(calls,before+1);
 resp=()=>json({output:[{content:[{text:'bad JSON '+secret}]}]});await assert.rejects(run(),e=>e.message.includes('INVALID_JSON')&&!e.message.includes(secret));
 resp=()=>{listeners.securitypolicyviolation({effectiveDirective:'connect-src',blockedURI:'https://api.openai.com',disposition:'enforce'});throw Error(secret)};await assert.rejects(run(),/CSP connect-src/);
 console.log('PASS: Luna payload, strict schema, HTTP 7 cases, redaction, offline, timeout, CORS/network, refusal retry, JSON, CSP');
})().catch(e=>{console.error(e);process.exit(1)});
