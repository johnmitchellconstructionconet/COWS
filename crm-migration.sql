-- JMitchell private buyer CRM. Additive schema; existing listings/forms remain intact.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists private.crm_admins(user_id uuid primary key references auth.users(id) on delete cascade);
-- The existing sole confirmed website administrator is the initial CRM administrator.
insert into private.crm_admins select id from auth.users where email_confirmed_at is not null on conflict do nothing;
create or replace function public.crm_is_admin() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.crm_admins where user_id=auth.uid())
$$;
revoke all on function public.crm_is_admin() from public,anon;
grant execute on function public.crm_is_admin() to authenticated,service_role;

create table public.crm_contacts(
 id uuid primary key default gen_random_uuid(), created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 name text not null default '', company text not null default '', email text, phone text, street text not null default '',
 city text not null default '', state text not null default '', zip text not null default '', source text not null default 'Manual',
 pipeline text not null default 'new' check(pipeline in ('new','qualified','active','customer','inactive')),
 tags text[] not null default '{}', notes text not null default '', last_contact_at timestamptz,
 email_status text not null default 'not_asked' check(email_status in ('not_asked','opted_in','opted_out')),
 consent_at timestamptz, consent_source text, mail_allowed boolean not null default true,
 categories text[] not null default '{}', breed text not null default '', stage text not null default '', age_contains text not null default '',
 min_head integer check(min_head>0), max_head integer check(max_head>0), criteria_notes text not null default '',
 match_all boolean not null default false, alerts_enabled boolean not null default false,
 unsubscribe_token uuid not null default gen_random_uuid() unique,
 check(min_head is null or max_head is null or min_head<=max_head),
 check(email is null or (length(email)<=254 and email ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')),
 check(email_status!='opted_in' or (email is not null and consent_at is not null and nullif(consent_source,'') is not null))
);
create unique index crm_email_unique on public.crm_contacts(lower(email)) where email is not null;
create index crm_phone_idx on public.crm_contacts(phone);
create index crm_contacts_pipeline_idx on public.crm_contacts(pipeline);
create table public.crm_activity(
 id uuid primary key default gen_random_uuid(), contact_id uuid not null references public.crm_contacts on delete cascade,
 created_at timestamptz not null default now(), kind text not null check(kind in ('lead','signup','call','text','email','note','mail','sale','consent')),
 detail text not null default '', source_key text unique
);
create index crm_activity_contact_idx on public.crm_activity(contact_id,created_at desc);
create table public.crm_purchases(
 id uuid primary key default gen_random_uuid(), contact_id uuid not null references public.crm_contacts on delete cascade,
 sale_date date not null default current_date, cattle text not null, head integer not null check(head>0), total numeric(12,2) check(total>=0),
 listing_id uuid references public.cattle_listings on delete set null, notes text not null default '', created_at timestamptz not null default now()
);
create index crm_purchases_contact_idx on public.crm_purchases(contact_id,sale_date desc);
create table public.crm_tasks(
 id uuid primary key default gen_random_uuid(), contact_id uuid not null references public.crm_contacts on delete cascade,
 title text not null, due_date date not null, completed_at timestamptz, created_at timestamptz not null default now()
);
create index crm_tasks_due_idx on public.crm_tasks(due_date) where completed_at is null;
create table public.crm_campaigns(
 id uuid primary key default gen_random_uuid(), created_at timestamptz not null default now(), subject text not null check(length(subject) between 1 and 150),
 body text not null check(length(body) between 1 and 12000), audience text not null default 'all',
 status text not null default 'draft' check(status in ('draft','queued','cancelled')), queued_at timestamptz
);
create table public.crm_settings(
 id int primary key check(id=1), delivery_enabled boolean not null default false, automation_enabled boolean not null default true
);
insert into public.crm_settings(id) values(1);
alter table public.cattle_listings add column if not exists crm_release_id uuid not null default gen_random_uuid();
create table public.crm_deliveries(
 id uuid primary key default gen_random_uuid(), contact_id uuid not null references public.crm_contacts on delete cascade,
 listing_id uuid references public.cattle_listings on delete cascade, release_id uuid,
 campaign_id uuid references public.crm_campaigns on delete cascade, recipient text not null,
 status text not null default 'queued' check(status in ('queued','sending','sent','failed','skipped')),
 created_at timestamptz not null default now(), next_attempt timestamptz not null default now(),
 attempts integer not null default 0, first_attempt timestamptz, claimed_at timestamptz, sent_at timestamptz,
 provider_id text, last_error text,
 check((listing_id is not null and release_id is not null and campaign_id is null) or (listing_id is null and release_id is null and campaign_id is not null))
);
create unique index crm_listing_delivery_once on public.crm_deliveries(release_id,lower(recipient)) where release_id is not null;
create unique index crm_campaign_delivery_once on public.crm_deliveries(campaign_id,lower(recipient)) where campaign_id is not null;
create index crm_delivery_work_idx on public.crm_deliveries(status,next_attempt);
create index crm_delivery_contact_idx on public.crm_deliveries(contact_id,created_at desc);
do $$ declare t text; begin foreach t in array array['crm_contacts','crm_activity','crm_purchases','crm_tasks','crm_campaigns','crm_settings','crm_deliveries'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select,insert,update,delete on public.%I to authenticated',t);
 execute format('grant all on public.%I to service_role',t);
 execute format('create policy crm_admin_only on public.%I for all to authenticated using ((select public.crm_is_admin())) with check ((select public.crm_is_admin()))',t);
 end loop; end $$;
-- Outbox is managed by server-side RPC only, not arbitrary client edits.
revoke insert,update,delete on public.crm_deliveries from authenticated;
-- Harden existing customer PII (the previous policies trusted every authenticated account).
alter policy "admin manage buyer list" on public.buyer_subscribers using ((select public.crm_is_admin())) with check ((select public.crm_is_admin()));
alter policy "admin manage leads" on public.leads using ((select public.crm_is_admin())) with check ((select public.crm_is_admin()));
alter policy "Authenticated can manage buyer list" on public.buyer_requests using ((select public.crm_is_admin())) with check ((select public.crm_is_admin()));
alter policy "admin manage cattle" on public.cattle_listings using ((select public.crm_is_admin())) with check ((select public.crm_is_admin()));
alter policy "admin manage media" on public.listing_media using ((select public.crm_is_admin())) with check ((select public.crm_is_admin()));
alter policy "admin insert site settings" on public.site_settings with check ((select public.crm_is_admin()));
alter policy "admin update site settings" on public.site_settings using ((select public.crm_is_admin())) with check ((select public.crm_is_admin()));
-- Signed-in non-admin visitors still see public inventory.
create policy crm_authenticated_public_listing on public.cattle_listings for select to authenticated using(status in ('available','sold'));
create policy crm_authenticated_public_media on public.listing_media for select to authenticated using(exists(select 1 from public.cattle_listings where id=listing_id and status in ('available','sold')));

create or replace function private.crm_normalize() returns trigger language plpgsql set search_path='' as $$
begin
 new.email:=nullif(lower(trim(new.email)),''); new.phone:=nullif(trim(new.phone),'');
 new.updated_at:=now();
 if tg_op='UPDATE' and new.email is distinct from old.email then
   new.email_status:='not_asked';new.consent_at:=null;new.consent_source:=null;new.unsubscribe_token:=gen_random_uuid();
 end if;
 if new.email_status='opted_out' then new.alerts_enabled:=false; end if;
 return new;
end $$;
create trigger crm_normalize_contact before insert or update on public.crm_contacts for each row execute function private.crm_normalize();

create or replace function private.crm_intake(p_name text,p_email text,p_phone text,p_interest text,p_head text,p_message text,p_source text,p_kind text,p_key text,p_optin boolean default false) returns uuid
language plpgsql security definer set search_path='' as $$
declare cid uuid;e text:=nullif(lower(trim(p_email)),'');ph text:=nullif(trim(p_phone),''); cats text[];n int; 
begin
 if e is not null and (length(e)>254 or e !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then e:=null; end if;
 if e is null and ph is null then return null; end if;
 if e is not null then
   select id into cid from public.crm_contacts where lower(email)=e;
 end if;
 if cid is null and ph is not null then
   -- Match a phone-only lead, never merge two different known emails.
   select count(*) into n from public.crm_contacts where regexp_replace(phone,'[^0-9]','','g')=regexp_replace(ph,'[^0-9]','','g') and (e is null or email is null);
   if n=1 then select id into cid from public.crm_contacts where regexp_replace(phone,'[^0-9]','','g')=regexp_replace(ph,'[^0-9]','','g') and (e is null or email is null); end if;
 end if;
 cats:=case when lower(coalesce(p_interest,'')) like '%pair%' then array['pairs'] when lower(coalesce(p_interest,'')) like '%feed%' then array['feeders'] when lower(coalesce(p_interest,'')) like '%bred%' then array['bred'] else '{}'::text[] end;
 if cid is null then
   insert into public.crm_contacts(name,email,phone,source,categories,criteria_notes,match_all)
   values(coalesce(p_name,''),e,ph,coalesce(p_source,'Website'),cats,concat_ws(' · ',nullif(p_head,''),nullif(p_message,'')),lower(coalesce(p_interest,'')) like '%anything%')
   on conflict(lower(email)) where email is not null do update set name=case when public.crm_contacts.name='' then excluded.name else public.crm_contacts.name end
   returning id into cid;
 else
   update public.crm_contacts set name=case when name='' then coalesce(p_name,'') else name end,email=coalesce(email,e),phone=coalesce(phone,ph) where id=cid;
 end if;
 -- Website opt-in does not override an existing unsubscribe, and never changes a saved buyer's criteria.
 if p_optin and e is not null then
   update public.crm_contacts set email_status='opted_in',consent_at=now(),consent_source='Website explicit availability opt-in',alerts_enabled=true
   where id=cid and email_status='not_asked' and email=e;
 end if;
 insert into public.crm_activity(contact_id,kind,detail,source_key)
 values(cid,p_kind,left(concat_ws(' · ',nullif(p_interest,''),nullif(p_head,''),nullif(p_message,'')),4000),p_key)
 on conflict(source_key) do nothing;
 return cid;
end $$;
create or replace function private.crm_capture_legacy() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='leads' then
 perform private.crm_intake(new.name,new.email,new.phone,new.interest,new.head_count_text,new.message,new.source,'lead','lead:'||new.id);
 elsif tg_table_name='buyer_subscribers' then
 perform private.crm_intake(new.name,new.email,new.phone,new.interest,new.head_count_text,new.notes,new.source,'signup','subscriber:'||new.id);
 else
 perform private.crm_intake(new.name,new.email,new.phone,new.interested_in,new.desired_head_count,new.notes,new.source,'signup','request:'||new.id);
 end if; return new;
end $$;
create trigger crm_capture_lead after insert on public.leads for each row execute function private.crm_capture_legacy();
create trigger crm_capture_subscriber after insert on public.buyer_subscribers for each row execute function private.crm_capture_legacy();
create trigger crm_capture_request after insert on public.buyer_requests for each row execute function private.crm_capture_legacy();
-- Backfill existing contacts without assuming marketing permission.
select private.crm_intake(name,email,phone,interest,head_count_text,message,source,'lead','lead:'||id) from public.leads;
select private.crm_intake(name,email,phone,interest,head_count_text,notes,source,'signup','subscriber:'||id) from public.buyer_subscribers;
select private.crm_intake(name,email,phone,interested_in,desired_head_count,notes,source,'signup','request:'||id) from public.buyer_requests;

create or replace function public.crm_website_optin(p_name text,p_email text,p_phone text,p_interest text,p_head text,p_notes text) returns void language plpgsql security definer set search_path='' as $$
begin
 if length(coalesce(p_email,''))>254 or p_email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then raise exception 'A valid email is required'; end if;
 perform private.crm_intake(left(p_name,160),p_email,left(p_phone,50),left(p_interest,100),left(p_head,100),left(p_notes,4000),'Website buyer list','consent',null,true);
end $$;
revoke all on function public.crm_website_optin(text,text,text,text,text,text) from public;
grant execute on function public.crm_website_optin(text,text,text,text,text,text) to anon,authenticated;
-- Unsubscribe by random unguessable token. No PII returned. Service worker performs confirmation UI.
create or replace function public.crm_unsubscribe(p_token uuid) returns void language plpgsql security definer set search_path='' as $$
begin
 update public.crm_contacts set email_status='opted_out',consent_at=now(),consent_source='Email unsubscribe' where unsubscribe_token=p_token and email_status<>'opted_out';
end $$;
revoke all on function public.crm_unsubscribe(uuid) from public,anon,authenticated;
grant execute on function public.crm_unsubscribe(uuid) to service_role;

create or replace function private.crm_match(c public.crm_contacts,l public.cattle_listings) returns boolean language sql stable set search_path='' as $$
select c.email_status='opted_in' and c.alerts_enabled and c.pipeline<>'inactive' and c.email is not null and l.status='available'
and (c.match_all or cardinality(c.categories)>0 or c.breed<>'' or c.stage<>'' or c.age_contains<>'' or c.min_head is not null or c.max_head is not null)
and (cardinality(c.categories)=0 or c.categories && (coalesce(l.tags,'{}')||array[l.category]) or ('bred'=any(c.categories) and (l.category in ('bred-cows','bred-heifers') or l.tags && array['bred','bred-cows','bred-heifers'])) or ('pairs'=any(c.categories) and l.category='cow-calf-pairs') or ('feeders'=any(c.categories) and l.category='feeder-cattle'))
and (c.breed='' or (nullif(l.breed,'') is not null and position(lower(c.breed) in lower(l.breed))>0))
and (c.stage='' or (nullif(l.pregnancy_stage,'') is not null and position(lower(c.stage) in lower(l.pregnancy_stage))>0))
and (c.age_contains='' or (nullif(l.age_text,'') is not null and position(lower(c.age_contains) in lower(l.age_text))>0))
and (c.min_head is null or (l.head_count is not null and l.head_count>=c.min_head))
and (c.max_head is null or (l.head_count is not null and l.head_count<=c.max_head))
$$;
create or replace function private.crm_queue(p_listing uuid) returns int language plpgsql security definer set search_path='' as $$
declare n int;
begin
 insert into public.crm_deliveries(contact_id,listing_id,release_id,recipient)
 select c.id,l.id,l.crm_release_id,c.email from public.crm_contacts c cross join public.cattle_listings l
 where l.id=p_listing and private.crm_match(c,l)
 on conflict do nothing;
 get diagnostics n=row_count; return n;
end $$;
create or replace function public.crm_listing_matches(p_listing uuid) returns table(contact_id uuid,name text,email text,already_queued boolean) language plpgsql security definer set search_path='' as $$
begin
 if not public.crm_is_admin() then raise exception 'Not authorized'; end if;
 return query select c.id,c.name,c.email,exists(select 1 from public.crm_deliveries d where d.release_id=l.crm_release_id and lower(d.recipient)=lower(c.email))
 from public.crm_contacts c cross join public.cattle_listings l where l.id=p_listing and private.crm_match(c,l);
end $$;
create or replace function public.crm_queue_listing(p_listing uuid) returns int language plpgsql security definer set search_path='' as $$
begin if not public.crm_is_admin() then raise exception 'Not authorized'; end if; return private.crm_queue(p_listing); end $$;
revoke all on function public.crm_listing_matches(uuid),public.crm_queue_listing(uuid) from public,anon;
grant execute on function public.crm_listing_matches(uuid),public.crm_queue_listing(uuid) to authenticated;

create or replace function private.crm_release_listing() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='UPDATE' and new.status='available' and old.status in ('draft','sold') then new.crm_release_id=gen_random_uuid(); end if;
 return new;
end $$;
create trigger crm_release_before before update on public.cattle_listings for each row execute function private.crm_release_listing();
create or replace function private.crm_listing_event() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status='available' and (select automation_enabled from public.crm_settings where id=1) then
   if tg_op='INSERT' then perform private.crm_queue(new.id);
   elsif old.status is distinct from new.status or old.tags is distinct from new.tags or old.category is distinct from new.category or old.head_count is distinct from new.head_count or old.pregnancy_stage is distinct from new.pregnancy_stage or old.breed is distinct from new.breed or old.age_text is distinct from new.age_text then perform private.crm_queue(new.id);
   end if;
 end if;
 return new;
end $$;
create trigger crm_listing_after after insert or update on public.cattle_listings for each row execute function private.crm_listing_event();

create or replace function public.crm_queue_campaign(p_campaign uuid) returns int language plpgsql security definer set search_path='' as $$
declare n int;camp public.crm_campaigns;
begin
 if not public.crm_is_admin() then raise exception 'Not authorized'; end if;
 select * into camp from public.crm_campaigns where id=p_campaign and status='draft' for update;
 if not found then raise exception 'Only draft campaigns can be queued'; end if;
 insert into public.crm_deliveries(contact_id,campaign_id,recipient)
 select id,camp.id,email from public.crm_contacts where email_status='opted_in' and email is not null and pipeline<>'inactive' and (camp.audience='all' or pipeline=camp.audience)
 on conflict do nothing;
 get diagnostics n=row_count;
 if n>0 then update public.crm_campaigns set status='queued',queued_at=now() where id=camp.id; end if;
 return n;
end $$;
revoke all on function public.crm_queue_campaign(uuid) from public,anon;
grant execute on function public.crm_queue_campaign(uuid) to authenticated;

-- Atomic, bounded claim; stale sends are retried within the provider's 24-hour idempotency window.
create or replace function public.crm_claim_deliveries() returns setof public.crm_deliveries language plpgsql security definer set search_path='' as $$
begin
 if not (select delivery_enabled from public.crm_settings where id=1) then return; end if;
 update public.crm_deliveries set status='skipped',last_error='Expired before delivery' where status='queued' and created_at<now()-interval '3 days';
 update public.crm_deliveries set status='failed',last_error='Retry window expired; verify provider before resending' where status in ('sending','queued') and first_attempt<now()-interval '20 hours';
 return query with work as (
 select d.id from public.crm_deliveries d where d.attempts<3 and d.created_at>=now()-interval '3 days'
 and ((d.status='queued' and d.next_attempt<=now()) or (d.status='sending' and d.claimed_at<now()-interval '10 minutes'))
 order by d.created_at limit 20 for update skip locked
 ) update public.crm_deliveries d set status='sending',attempts=d.attempts+1,claimed_at=now(),first_attempt=coalesce(d.first_attempt,now()) from work where d.id=work.id returning d.*;
end $$;
create or replace function public.crm_delivery_payload(p_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare d public.crm_deliveries;c public.crm_contacts;l public.cattle_listings;camp public.crm_campaigns;
begin
 if not (select delivery_enabled from public.crm_settings where id=1) then return null; end if;
 select * into d from public.crm_deliveries where id=p_id and status='sending';
 if not found then return null; end if;
 select * into c from public.crm_contacts where id=d.contact_id;
 if not found or c.email_status<>'opted_in' or c.pipeline='inactive' or c.email is distinct from d.recipient then return null; end if;
 if d.listing_id is not null then
  select * into l from public.cattle_listings where id=d.listing_id and crm_release_id=d.release_id;
  if not found or not coalesce(private.crm_match(c,l),false) or not (select automation_enabled from public.crm_settings where id=1) then return null; end if;
  return jsonb_build_object('email',c.email,'name',c.name,'token',c.unsubscribe_token,'listing',jsonb_build_object('title',l.title,'head_count',l.head_count,'breed',l.breed,'age',l.age_text,'stage',l.pregnancy_stage,'price',l.price_text,'location',l.location));
 else
  select * into camp from public.crm_campaigns where id=d.campaign_id and status='queued';
  if not found or not (camp.audience='all' or camp.audience=c.pipeline) then return null; end if;
  return jsonb_build_object('email',c.email,'name',c.name,'token',c.unsubscribe_token,'subject',camp.subject,'body',camp.body);
 end if;
end $$;
revoke all on function public.crm_claim_deliveries(),public.crm_delivery_payload(uuid) from public,anon,authenticated;
grant execute on function public.crm_claim_deliveries(),public.crm_delivery_payload(uuid) to service_role;

-- Auto-create relationship follow-up after each purchase, and maintain customer history.
create or replace function private.crm_purchase_event() returns trigger language plpgsql security definer set search_path='' as $$
begin
 update public.crm_contacts set pipeline='customer' where id=new.contact_id;
 insert into public.crm_activity(contact_id,kind,detail,source_key) values(new.contact_id,'sale',new.head||' head · '||new.cattle,'purchase:'||new.id) on conflict do nothing;
 insert into public.crm_tasks(contact_id,title,due_date) values(new.contact_id,'Check in after purchase',greatest(current_date,new.sale_date+7));
 return new;
end $$;
create trigger crm_purchase_after after insert on public.crm_purchases for each row execute function private.crm_purchase_event();
create or replace function private.crm_contact_activity() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.kind in ('call','text','email','mail') then update public.crm_contacts set last_contact_at=greatest(coalesce(last_contact_at,new.created_at),new.created_at) where id=new.contact_id; end if;
 return new;
end $$;
create trigger crm_activity_after after insert on public.crm_activity for each row execute function private.crm_contact_activity();
