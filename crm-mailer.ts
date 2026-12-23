import { createClient } from "npm:@supabase/supabase-js@2";
const base=Deno.env.get("SUPABASE_URL")!, service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, anon=Deno.env.get("SUPABASE_ANON_KEY")!;
const db=createClient(base,service,{auth:{persistSession:false,autoRefreshToken:false}});
const callback=base+"/functions/v1/crm-mailer", website="https://www.jmitchellcattleco.com", admin=website+"/#admin/crm";
const clientId=Deno.env.get("CRM_GOOGLE_CLIENT_ID"), clientSecret=Deno.env.get("CRM_GOOGLE_CLIENT_SECRET"), address=Deno.env.get("CRM_MAILING_ADDRESS");
const oauthReady=!!(clientId&&clientSecret);
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, GET, OPTIONS"};
const json=(o:unknown,status=200)=>new Response(JSON.stringify(o),{status,headers:{...cors,"Content-Type":"application/json","Cache-Control":"no-store"}});
const html=(s:string,status=200)=>new Response("<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'><title>JMitchell Cattle Co.</title><style>body{font:17px system-ui;background:#f6f0e7;color:#35312b;max-width:520px;margin:12vh auto;padding:24px}button,a{display:inline-block;background:#54504a;color:white;padding:13px 17px;border-radius:6px;border:0;text-decoration:none;font:inherit}</style>"+s,{status,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"}});
const h=(s:unknown)=>String(s??"").replace(/[&<>"']/g,x=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[x]!));
const clean=(s:unknown)=>String(s??"").replace(/[\r\n]/g," ").trim();
const utf8=(s:string)=>{const a=new TextEncoder().encode(s);let str="";for(let i=0;i<a.length;i+=8192)str+=String.fromCharCode(...a.subarray(i,i+8192));return btoa(str)};
const base64url=(s:string)=>utf8(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const utfHeader=(s:string)=>"=?UTF-8?B?"+utf8(clean(s))+"?=";
async function rpc(name:string,args:Record<string,unknown>={}){const {data,error}=await db.rpc(name,args);if(error)throw new Error("Database operation failed");return data;}
async function isAdmin(req:Request){const token=req.headers.get("authorization");if(!token?.startsWith("Bearer "))return false;const auth=createClient(base,anon,{global:{headers:{Authorization:token}},auth:{persistSession:false,autoRefreshToken:false}});const {data,error}=await auth.rpc("crm_is_admin");return !error&&data===true;}
async function tokenExchange(params:Record<string,string>){const r=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({...params,client_id:clientId!,client_secret:clientSecret!}),signal:AbortSignal.timeout(12000)});if(!r.ok)throw new Error("Gmail authorization failed");return await r.json();}
async function dispatch(){
 if(!oauthReady||!address)return json({paused:true,reason:"Sender or mailing address not configured"});
 const account=await rpc("crm_oauth_get");if(!account?.refresh_token)return json({paused:true,reason:"Gmail not connected"});
 // Refresh before claiming a batch. A revoked token leaves the queue untouched.
 let access;try{access=(await tokenExchange({grant_type:"refresh_token",refresh_token:account.refresh_token})).access_token;}catch{await db.from("crm_settings").update({delivery_enabled:false}).eq("id",1);return json({paused:true,reason:"Gmail authorization failed; reconnect Gmail"},503);}
 const jobs=await rpc("crm_claim_deliveries");let sent=0,failed=0;
 for(const job of jobs||[]){
  const update=async(p:Record<string,unknown>)=>{const {error}=await db.from("crm_deliveries").update(p).eq("id",job.id).eq("status","sending");if(error)throw new Error("Delivery log update failed");};
  try{
   const p=await rpc("crm_delivery_payload",{p_id:job.id});if(!p){await update({status:"skipped",last_error:"Buyer, listing or campaign is no longer eligible (or sending paused)"});continue;}
   const l=p.listing,subject=clean(l?"Cattle available: "+l.title:p.subject).slice(0,150);
   const facts=l?[l.head_count?l.head_count+" head":"",l.breed,l.age,l.stage,l.price,l.location].filter(Boolean).join(" • "):"";
   const message=l?"We have a group of cattle available that matches the buying preferences you shared with us.\n\n"+l.title+"\n"+facts+"\n\nView the current offering and availability on our website.":p.body;
   const unsub=callback+"?unsubscribe="+encodeURIComponent(p.token);
   const text=(p.name?"Hi "+clean(p.name)+",\n\n":"")+message+"\n\nView available cattle: "+website+"/#cattle\n\nJMitchell Cattle Co.\n"+address+"\nUnsubscribe: "+unsub;
   const body="<div style='font:16px Georgia,sans-serif;color:#312b24;max-width:600px;margin:0 auto'><div style='background:#54504a;color:#fff;padding:22px;font-size:22px'>JMitchell Cattle Co.</div><div style='padding:22px;background:#faf6ee'><h2>"+h(subject)+"</h2><p>"+h(p.name?"Hi "+p.name+",":"Hello,")+"</p><p style='line-height:1.65;white-space:pre-wrap'>"+h(message)+"</p><p><a style='background:#54504a;color:#fff;padding:12px 19px;display:inline-block;text-decoration:none' href='"+website+"/#cattle'>View available cattle</a></p><p style='font-size:12px;color:#666'>JMitchell Cattle Co.<br>"+h(address)+"<br><a href='"+h(unsub)+"'>Unsubscribe from marketing emails</a></p></div></div>";
   const boundary="crm_"+job.id.replace(/-/g,"");
   const mime=["From: "+utfHeader("JMitchell Cattle Co.")+" <"+clean(account.sender)+">","To: "+clean(p.email),"Subject: "+utfHeader(subject),"Message-ID: <crm-"+job.id+"@jmitchellcattleco.com>","MIME-Version: 1.0","List-Unsubscribe: <"+unsub+">","List-Unsubscribe-Post: List-Unsubscribe=One-Click",'Content-Type: multipart/alternative; boundary="'+boundary+'"',"","--"+boundary,"Content-Type: text/plain; charset=UTF-8","Content-Transfer-Encoding: base64","",utf8(text),"--"+boundary,"Content-Type: text/html; charset=UTF-8","Content-Transfer-Encoding: base64","",utf8(body),"--"+boundary+"--",""].join("\r\n");
   const r=await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send",{method:"POST",headers:{Authorization:"Bearer "+access,"Content-Type":"application/json"},body:JSON.stringify({raw:base64url(mime)}),signal:AbortSignal.timeout(12000)});
   if(r.ok){const result=await r.json();await update({status:"sent",sent_at:new Date().toISOString(),provider_id:result.id,last_error:null});sent++;continue;}
   // Only explicit rejections are retried. Timeout/server failures are ambiguous and require review.
   if([401,403,429].includes(r.status)&&job.attempts<3){await update({status:"queued",next_attempt:new Date(Date.now()+60*60000).toISOString(),last_error:"Gmail rejected request ("+r.status+"); retry delayed"});if(r.status!==429)await db.from("crm_settings").update({delivery_enabled:false}).eq("id",1);}
   else {await update({status:"failed",last_error:"Gmail response "+r.status+"; check Sent before retrying"});failed++;}
  }catch{try{await update({status:"failed",last_error:"Send outcome unknown. Check Gmail Sent before manual follow-up."});}catch{}failed++;}
 }
 return json({sent,failed,claimed:jobs?.length||0});
}
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response(null,{headers:cors});
 const url=new URL(req.url),unsub=url.searchParams.get("unsubscribe");
 try{
  if(unsub){
   if(!/^[0-9a-f-]{36}$/i.test(unsub))return html("<h1>Invalid link</h1>",400);
   if(req.method==="GET")return html("<h1>Unsubscribe from cattle emails?</h1><p>You can still contact JMitchell Cattle Co. directly.</p><form method='POST'><button type='submit'>Confirm unsubscribe</button></form>");
   if(req.method==="POST"){await rpc("crm_unsubscribe",{p_token:unsub});return html("<h1>You are unsubscribed.</h1><p>No further marketing emails will be sent.</p><a href='"+website+"'>Return to website</a>");}
   return json({error:"Method not allowed"},405);
  }
  if(req.method==="GET"&&(url.searchParams.has("code")||url.searchParams.has("error"))){
   const code=url.searchParams.get("code"),state=url.searchParams.get("state");
   if(!oauthReady||!code||!state||!/^[0-9a-f-]{36}$/i.test(state)||!await rpc("crm_oauth_consume",{p_state:state}))return html("<h1>Gmail connection was not completed.</h1><a href='"+admin+"'>Return to CRM</a>",400);
   const tokens=await tokenExchange({grant_type:"authorization_code",code,redirect_uri:callback});
   if(!tokens.refresh_token||!tokens.access_token)return html("<h1>Gmail did not grant offline access.</h1><p>Reconnect and approve the send permission.</p><a href='"+admin+"'>Return to CRM</a>",400);
   const user=await fetch("https://openidconnect.googleapis.com/v1/userinfo",{headers:{Authorization:"Bearer "+tokens.access_token},signal:AbortSignal.timeout(10000)});
   const info=await user.json();if(!user.ok||!info.email_verified||!info.email)throw new Error("Verified Gmail address unavailable");
   await rpc("crm_oauth_save",{p_sender:info.email,p_refresh:tokens.refresh_token});
   return html("<h1>Gmail connected.</h1><p>Delivery remains paused. Review the CRM settings before enabling automated email.</p><a href='"+admin+"'>Return to CRM</a>");
  }
  if(req.method!=="POST")return json({error:"Method not allowed"},405);
  const data=await req.json();
  if(data.action==="dispatch"){
   const token=req.headers.get("x-crm-scheduler");if(!token||!await rpc("crm_verify_scheduler",{p_token:token}))return json({error:"Unauthorized"},401);
   return await dispatch();
  }
  if(!await isAdmin(req))return json({error:"Unauthorized"},401);
  if(data.action==="status"){const account=oauthReady?await rpc("crm_oauth_get"):null;return json({ready:!!(oauthReady&&account?.refresh_token&&address),oauth_ready:oauthReady,sender:account?.sender||null,address_configured:!!address});}
  if(data.action==="connect"){
   if(!oauthReady)return json({error:"Google OAuth application credentials not configured"},409);
   const state=await rpc("crm_oauth_start");
   return json({url:"https://accounts.google.com/o/oauth2/v2/auth?"+new URLSearchParams({client_id:clientId!,redirect_uri:callback,response_type:"code",scope:"openid email https://www.googleapis.com/auth/gmail.send",access_type:"offline",prompt:"consent select_account",state})});
  }
  return json({error:"Unknown action"},400);
 }catch{return json({error:"CRM email service operation failed"},500);}
});
