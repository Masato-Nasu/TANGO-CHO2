// Local-only test harness: generated keys, no network or production binding.
import {send} from './worker.mjs';
export default {async fetch(request){
 const {subscription,keys,status}=await request.json();let calls=0;
 try{
  const response=await send(subscription,{VAPID_SUBJECT:'https://example.test/',VAPID_PUBLIC_KEY:keys.publicKey,VAPID_PRIVATE_KEY:keys.privateKey},'test',async(url,options)=>{
   calls++;
   const outgoing=new Request(url,options);
   if(outgoing.redirect!=='manual')throw new Error('Wrong redirect policy');
   if(!outgoing.headers.get('Authorization')||!outgoing.body)throw new Error('Missing encrypted request');
   return new Response(null,{status,headers:status>=300&&status<400?{Location:'https://example.invalid/'}:{}});
  });
  return Response.json({ok:response.ok,calls,status:response.status});
 }catch(e){return Response.json({ok:false,calls,redirectRejected:e.message==='Push redirect rejected'});}
}};
