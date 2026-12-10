import webpush from 'web-push';

const hash = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(x=>x.toString(16).padStart(2,'0')).join('');
// Byte-bounded parsing: reject before retaining an entire untrusted request body.
class InputError extends Error {constructor(status,message){super(message);this.status=status;}}
const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
async function readJson(request,limit){
  if((request.headers.get('Content-Type')||'').split(';',1)[0].trim().toLowerCase()!=='application/json')throw new InputError(415,'JSON required');
  const length=request.headers.get('Content-Length');
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>limit))throw new InputError(413,'Too large');
  if(!request.body)throw new InputError(400,'Invalid JSON');
  const reader=request.body.getReader(),data=new Uint8Array(limit);let offset=0;
  try{
    while(true){
      const {done,value}=await reader.read();if(done)break;
      if(value.byteLength>limit-offset){try{await reader.cancel();}catch{}throw new InputError(413,'Too large');}
      data.set(value,offset);offset+=value.byteLength;
    }
    const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(0,offset)));
    if(!isObject(body))throw new InputError(400,'Invalid JSON object');
    return body;
  }catch(e){if(e instanceof InputError)throw e;throw new InputError(400,'Invalid JSON');}
  finally{reader.releaseLock();}
}
// Best-effort per-isolate burst protection; not a distributed quota.
// Bounded state, no persisted IP addresses or management tokens.
export function makeBurstLimiter({limit,windowMs,maxEntries=2048,clock=Date.now}){
  const entries=new Map();
  return key=>{
    const now=clock();let entry=entries.get(key);
    if(entry&&entry.until<=now){entries.delete(key);entry=null;}
    if(!entry){
      if(entries.size>=maxEntries){
        for(const [k,v] of entries)if(v.until<=now)entries.delete(k);
        if(entries.size>=maxEntries)return false;
      }
      entry={until:now+windowMs,count:0};entries.set(key,entry);
    }
    if(entry.count>=limit)return false;
    entry.count++;return true;
  };
}
const registrationAllowed=makeBurstLimiter({limit:12,windowMs:60000});
const testAllowed=makeBurstLimiter({limit:1,windowMs:30000});
export function validSubscription(sub) {
  if (!isObject(sub) || typeof sub.endpoint !== 'string' || sub.endpoint.length > 2000 || !isObject(sub.keys) || typeof sub.keys.p256dh!=='string' || typeof sub.keys.auth!=='string') return false;
  let u;try {u=new URL(sub.endpoint);}catch{return false;}
  const h=u.hostname;
  const host=h==='fcm.googleapis.com'||h==='updates.push.services.mozilla.com'||h.endsWith('.push.services.mozilla.com')||h==='web.push.apple.com'||h.endsWith('.push.apple.com')||h.endsWith('.notify.windows.com');
  return u.protocol==='https:' && !u.username && !u.password && !u.port && !u.hash && host && /^[\w-]{87}$/.test(sub.keys.p256dh) && /^[\w-]{22}$/.test(sub.keys.auth);
}
export function normalizeTimes(times) {
  if (!Array.isArray(times) || times.length < 1 || times.length > 6 || !times.every(t => typeof t === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t))) return null;
  return [...new Set(times)].sort();
}
export function notificationSlot(timestamp) {
  const date = new Date(timestamp + 9*60*60*1000);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0,16).replace('T',' ') : '';
}
async function removeSubscription(env,id) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM schedules WHERE subscription_id = ?').bind(id),
    env.DB.prepare('DELETE FROM subscriptions WHERE id = ?').bind(id)
  ]);
}
function reply(data,status,origin) {return Response.json(data,{status,headers:{'Access-Control-Allow-Origin':origin,'Vary':'Origin','Cache-Control':'no-store','Access-Control-Allow-Headers':'Content-Type, Authorization','Access-Control-Allow-Methods':'GET, POST, PUT, DELETE, OPTIONS'}});}
async function authorized(request,env,id) {
  const token=(request.headers.get('Authorization')||'').replace(/^Bearer /,'');
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const row=await env.DB.prepare('SELECT * FROM subscriptions WHERE id = ?').bind(id).first();
  return row && row.token_hash===await hash(token)?row:null;
}
export async function send(sub,env,slot,transport=fetch) {
  if(!validSubscription(sub))throw new Error('Invalid push subscription');
  const options={TTL:1800,urgency:'normal',topic:'tc2-commute',vapidDetails:{subject:env.VAPID_SUBJECT,publicKey:env.VAPID_PUBLIC_KEY,privateKey:env.VAPID_PRIVATE_KEY}};
  const details=webpush.generateRequestDetails(sub,JSON.stringify({slot}),options);
  // The production compatibility date predates support for redirect:'error'.
  // 'manual' plus explicit rejection is fail-closed and does not forward credentials.
  const response=await transport(details.endpoint,{method:details.method,headers:details.headers,body:details.body,redirect:'manual'});
  if(response.status>=300&&response.status<400)throw new Error('Push redirect rejected');
  return response;
}
export async function deliver(env,timestamp,transport=fetch) {
  const slot=notificationSlot(timestamp);if(!slot)return;
  let lastId='';
  while(true){
    const {results}=await env.DB.prepare('SELECT s.* FROM subscriptions s JOIN schedules t ON t.subscription_id = s.id WHERE s.id > ? AND EXISTS (SELECT 1 FROM json_each(t.times) WHERE value = ?) ORDER BY s.id LIMIT 100').bind(lastId,slot.slice(-5)).all();
    if(!results.length)break;
    for(const row of results){
      lastId=row.id;
      const claim=await env.DB.prepare('UPDATE subscriptions SET last_slot = ? WHERE id = ? AND last_slot != ?').bind(slot,row.id,slot).run();
      if(!claim.meta.changes)continue;
      try {
        const subscription=JSON.parse(row.subscription);
        if(!validSubscription(subscription))throw new Error('invalid subscription');
        const response=await send(subscription,env,slot,transport);
        if(response.status===404||response.status===410)await removeSubscription(env,row.id);
        else if(!response.ok)throw new Error('push failed');
      }catch{
        // Retry duplicate trigger deliveries without recording endpoints or tokens in logs.
        await env.DB.prepare('UPDATE subscriptions SET last_slot = ? WHERE id = ? AND last_slot = ?').bind('',row.id,slot).run();
        console.error('Notification delivery failed');
      }
    }
    if(results.length<100)break;
  }
}
export default {
  async fetch(request,env){
    const allowed=env.ALLOWED_ORIGIN;
    const origin=request.headers.get('Origin');
    if(!allowed||origin!==allowed)return new Response('Forbidden',{status:403,headers:{'Cache-Control':'no-store','Vary':'Origin'}});
    const json=(data,status=200)=>reply(data,status,allowed);
    const {pathname}=new URL(request.url);
    try{
    if(request.method==='OPTIONS')return reply({},200,allowed);
    if(pathname==='/config'&&request.method==='GET'){
      if(!env.VAPID_PUBLIC_KEY||!env.VAPID_PRIVATE_KEY)return json({error:'通知サーバーの鍵を設定してください。'},503);
      return json({service:'tangocho2-notifications',publicKey:env.VAPID_PUBLIC_KEY,defaultTimes:['08:45','18:15'],scheduleVersion:2,maxTimes:6,timezone:'Asia/Tokyo'});
    }
    if(pathname==='/subscriptions'&&request.method==='POST'){
      const ip=request.headers.get('CF-Connecting-IP');
      if(ip&&ip.length<=64&&!registrationAllowed(ip))return json({error:'登録が多すぎます。少し時間をおいて再試行してください。'},429);
      const body=await readJson(request,5000);
      const candidate=body.subscription ?? body;
      const times=normalizeTimes(body.times ?? ['08:45','18:15']);
      if(!times)return json({error:'通知時刻を1〜6件、HH:mm形式で指定してください。'},400);
      if(!validSubscription(candidate))return json({error:'Invalid push subscription'},400);
      const sub={endpoint:candidate.endpoint,keys:{p256dh:candidate.keys.p256dh,auth:candidate.keys.auth}};
      const id=crypto.randomUUID(),token=[...crypto.getRandomValues(new Uint8Array(32))].map(x=>x.toString(16).padStart(2,'0')).join('');
      try{await env.DB.batch([env.DB.prepare('INSERT INTO subscriptions (id, endpoint, subscription, token_hash, created_at) VALUES (?, ?, ?, ?, ?)').bind(id,sub.endpoint,JSON.stringify(sub),await hash(token),new Date().toISOString()),env.DB.prepare('INSERT INTO schedules (subscription_id, times) VALUES (?, ?)').bind(id,JSON.stringify(times))]);}
      catch{return json({error:'登録できませんでした。通知を解除してから再度登録してください。'},409);}
      return json({id,token,times},201);
    }
    const match=pathname.match(/^\/subscriptions\/([a-f0-9-]{36})(\/test)?$/);
    if(match){
      const row=await authorized(request,env,match[1]);if(!row)return json({error:'Unauthorized'},401);
      if(request.method==='GET'&&!match[2]){
        const schedule=await env.DB.prepare('SELECT times FROM schedules WHERE subscription_id = ?').bind(row.id).first();
        return json({times:schedule ? JSON.parse(schedule.times) : ['08:45','18:15']});
      }
      if(request.method==='PUT'&&!match[2]){
        const body=await readJson(request,1000);
        const times=normalizeTimes(body.times);if(!times)return json({error:'通知時刻を1〜6件、HH:mm形式で指定してください。'},400);
        await env.DB.prepare('INSERT INTO schedules (subscription_id, times) VALUES (?, ?) ON CONFLICT(subscription_id) DO UPDATE SET times = excluded.times').bind(row.id,JSON.stringify(times)).run();
        return json({times});
      }
      if(request.method==='DELETE'&&!match[2]){await removeSubscription(env,row.id);return json({ok:true});}
      if(request.method==='POST'&&match[2]){
        if(!testAllowed(row.id))return json({error:'テスト通知は30秒以上間隔をあけてください。'},429);
        try{const response=await send(JSON.parse(row.subscription),env,'test');return json({ok:response.ok},response.ok?200:502);}catch{return json({error:'通知を送信できませんでした。'},502);}
      }
    }
    return json({error:'Not found'},404);
    }catch(e){if(e instanceof InputError)return json({error:e.message},e.status);return json({error:'通知サーバーでエラーが発生しました。'},500);}
  },
  async scheduled(event,env,ctx){ctx.waitUntil(deliver(env,event.scheduledTime));}
};
