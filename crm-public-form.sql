-- Additive deployment: restrict all RPCs to service_role, leave legacy public policies until the new frontend is live.
create table if not exists private.crm_web_challenges (
  token uuid primary key default gen_random_uuid(), answer integer not null, created_at timestamptz not null default now()
);
create table if not exists private.crm_web_rate (
  key text not null, bucket timestamptz not null, count integer not null default 1, primary key(key,bucket)
);
alter table private.crm_web_challenges enable row level security;
alter table private.crm_web_rate enable row level security;
revoke all on private.crm_web_challenges,private.crm_web_rate from public,anon,authenticated;
create or replace function public.crm_web_rate(p_key text,p_limit integer)
returns boolean language plpgsql security definer set search_path='' as $$
declare n integer;
begin
  delete from private.crm_web_rate where bucket < now()-interval '2 hours';
  insert into private.crm_web_rate(key,bucket) values(p_key,date_trunc('hour',now()))
  on conflict(key,bucket) do update set count=private.crm_web_rate.count+1 returning count into n;
  return n<=p_limit;
end $$;
create or replace function public.crm_web_challenge()
returns jsonb language plpgsql security definer set search_path='' as $$
declare a integer:=floor(random()*8+2); b integer:=floor(random()*8+2); t uuid;
begin
  delete from private.crm_web_challenges where created_at < now()-interval '10 minutes';
  insert into private.crm_web_challenges(answer) values(a+b) returning token into t;
  return jsonb_build_object('token',t,'question',a||' + '||b||' = ?');
end $$;
create or replace function public.crm_web_verify(p_token uuid,p_answer integer)
returns boolean language plpgsql security definer set search_path='' as $$
declare r private.crm_web_challenges%rowtype;
begin
  delete from private.crm_web_challenges where token=p_token returning * into r;
  return coalesce(r.answer=p_answer and r.created_at between now()-interval '10 minutes' and now()-interval '1 second',false);
end $$;
create or replace function public.crm_secure_intake(p_kind text,p_data jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare n text:=left(trim(coalesce(p_data->>'name','')),160); e text:=nullif(lower(trim(coalesce(p_data->>'email',''))),''); ph text:=nullif(left(trim(coalesce(p_data->>'phone','')),50),'');
 i text:=left(trim(coalesce(p_data->>'interest','')),100); h text:=left(trim(coalesce(p_data->>'head_count_text','')),100); m text:=left(trim(coalesce(p_data->>'message','')),4000);
 src text; lid uuid; lt text; sid uuid; prior uuid;
begin
 if p_kind not in ('home','signup','inquiry') then raise exception 'Invalid form'; end if;
 if n='' or (e is null and ph is null) or (p_kind in ('home','signup') and e is null)
   or (e is not null and (length(e)>254 or e !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'))
   or (ph is not null and length(regexp_replace(ph,'[^0-9]','','g'))<7) then raise exception 'Invalid contact details'; end if;
 src:=case p_kind when 'home' then 'homepage buyer list' when 'signup' then 'available cattle buyer list' else 'cattle inquiry' end;
 if p_kind in ('home','signup') then
   select id into prior from public.buyer_subscribers where email=e;
   insert into public.buyer_subscribers(name,email,phone,interest,head_count_text,notes,source)
    values(n,e,ph,i,h,m,src)
    on conflict(email) do update set name=excluded.name,phone=coalesce(excluded.phone,public.buyer_subscribers.phone),interest=excluded.interest,head_count_text=excluded.head_count_text,notes=excluded.notes
    returning id into sid;
   if prior is not null then
     perform private.crm_intake(n,e,ph,i,h,m,src,'signup','resubscribe:'||gen_random_uuid(),false);
   end if;
   if p_data->>'opt_in'='true' then perform public.crm_website_optin(n,e,ph,i,h,m); end if;
 end if;
 if p_kind in ('home','inquiry') then
   if p_kind='inquiry' and nullif(p_data->>'listing_id','') is not null then
     select id,title into lid,lt from public.cattle_listings where id=(p_data->>'listing_id')::uuid and status in ('available','sold');
     if lid is null then raise exception 'Listing is not available'; end if;
   end if;
   insert into public.leads(name,email,phone,interest,head_count_text,message,listing_id,listing_title,source,status)
   values(n,e,ph,i,h,m,lid,lt,src,'new');
 end if;
end $$;
revoke execute on function public.crm_web_rate(text,integer),public.crm_web_challenge(),public.crm_web_verify(uuid,integer),public.crm_secure_intake(text,jsonb) from public,anon,authenticated;
grant execute on function public.crm_web_rate(text,integer),public.crm_web_challenge(),public.crm_web_verify(uuid,integer),public.crm_secure_intake(text,jsonb) to service_role;
