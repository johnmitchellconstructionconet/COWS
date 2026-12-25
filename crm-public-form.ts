import { createClient } from "npm:@supabase/supabase-js@2";
const url=Deno.env.get("SUPABASE_URL")!;
const service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db=createClient(url,service,{auth:{persistSession:false}});
const key=Deno.env.get("CRM_RECAPTCHA_SITE_KEY")||"";
const secret=Deno.env.get("CRM_RECAPTCHA_SECRET")||"";
const hosts=new Set((Deno.env.get("CRM_RECAPTCHA_HOSTS")||"jmitchellcattleco.com,www.jmitchellcattleco.com,cows-nine.vercel.app,cows-git-integrated-buyer-crm-mcd-s-projects1.vercel.app").split(",").map(x=>x.trim().toLowerCase()));
const headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json","Cache-Control":"no-store"};
const reply=(obj:unknown,status=200)=>new Response(JSON.stringify(obj),{status,headers});
const rpc=async(name:string,args:Record<string,unknown>={})=>{const {data,error}=await db.rpc(name,args);if(error)throw new Error(error.code||"database");return data};
const hash=async(value:string)=>{
 const k=await crypto.subtle.importKey("raw",new TextEncoder().encode(service),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return [...new Uint8Array(await crypto.subtle.sign("HMAC",k,new TextEncoder().encode(value)))].map(x=>x.toString(16).padStart(2,"0")).join("");
};
const rate=async(id:string,max:number)=>await rpc("crm_web_rate",{p_key:await hash(id),p_limit:max});
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="POST")return reply({error:"Invalid request."},405);
 try{
  if(Boolean(key)!==Boolean(secret))return reply({error:"Security verification is temporarily unavailable."},503);
  const origin=req.headers.get("origin");
  if(origin){let hostname;try{hostname=new URL(origin).hostname}catch{return reply({error:"Invalid origin."},403)}if(!hosts.has(hostname))return reply({error:"Invalid origin."},403)}
  const raw=await req.text();if(raw.length>20000)return reply({error:"Submission is too large."},413);
  let b;try{b=JSON.parse(raw)}catch{return reply({error:"Invalid request."},400)}
  if(!b||typeof b!=="object"||Array.isArray(b))return reply({error:"Invalid request."},400);
  const ip=(req.headers.get("cf-connecting-ip")||req.headers.get("x-forwarded-for")?.split(",").pop()||"unknown").trim();
  if(b.action==="challenge"){
    if(!await rate("challenge-global",2000)||!await rate("challenge:"+ip,80))return reply({error:"Too many attempts. Please try again later."},429);
    if(key)return reply({mode:"google",siteKey:key});
    return reply({mode:"challenge",...await rpc("crm_web_challenge")});
  }
  if(b.action!=="submit"||!["home","signup","inquiry"].includes(b.kind))return reply({error:"Invalid form."},400);
  if(!await rate("submit-global",500)||!await rate("submit:"+ip,20))return reply({error:"Too many attempts. Please try again later."},429);
  const d=b.data;if(!d||typeof d!=="object"||d.website)return reply({error:"Security check failed."},400);
  const clean=(s:unknown,max:number)=>typeof s==="string"?s.trim().slice(0,max):"";
  const data={name:clean(d.name,160),email:clean(d.email,254).toLowerCase(),phone:clean(d.phone,50),interest:clean(d.interest,100),head_count_text:clean(d.head_count_text,100),message:clean(d.message,4000),listing_id:clean(d.listing_id,36),opt_in:d.opt_in===true};
  if(!data.name||(!data.email&&!data.phone)||(b.kind!=="inquiry"&&!data.email)|| (data.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email))||(data.phone&&data.phone.replace(/\D/g,"").length<7))return reply({error:"Enter a name and valid contact details."},400);
  if(data.listing_id&&!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(data.listing_id))return reply({error:"Invalid listing."},400);
  let ok=false;
  if(key){
    if(typeof b.googleToken==="string"&&b.googleToken.length<=4096){
      const res=await fetch("https://www.google.com/recaptcha/api/siteverify",{method:"POST",body:new URLSearchParams({secret,response:b.googleToken}),signal:AbortSignal.timeout(10000)});
      const verified=await res.json();ok=verified.success===true&&hosts.has(String(verified.hostname).toLowerCase());
    }
  }else if(typeof b.token==="string"&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(b.token)&&Number.isInteger(b.answer)){
    ok=await rpc("crm_web_verify",{p_token:b.token,p_answer:b.answer});
  }
  if(!ok)return reply({error:"Security check incorrect or expired. Please try the new challenge."},400);
  if(!await rate("contact:"+ (data.email||data.phone.replace(/\D/g,"")),6))return reply({error:"Too many submissions. Please try again later."},429);
  await rpc("crm_secure_intake",{p_kind:b.kind,p_data:data});
  return reply({ok:true});
 }catch{return reply({error:"We could not submit your request. Please try again or call us."},503)}
});
