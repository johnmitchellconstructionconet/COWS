-- Secure Gmail OAuth token storage; no OAuth secrets in browser or repo.
create table private.crm_oauth_states(state uuid primary key default gen_random_uuid(), created_at timestamptz not null default now());
create table private.crm_email_account(id integer primary key check(id=1), sender text not null, token_secret_id uuid not null);
create or replace function public.crm_oauth_start() returns uuid language plpgsql security definer set search_path='' as $$
declare s uuid; begin
 delete from private.crm_oauth_states where created_at<now()-interval '10 minutes';
 insert into private.crm_oauth_states default values returning state into s;return s;end $$;
create or replace function public.crm_oauth_consume(p_state uuid) returns boolean language plpgsql security definer set search_path='' as $$
declare s uuid; begin
 delete from private.crm_oauth_states where state=p_state and created_at>=now()-interval '10 minutes' returning state into s;return s is not null;end $$;
create or replace function public.crm_oauth_save(p_sender text,p_refresh text) returns void language plpgsql security definer set search_path='' as $$
declare sid uuid; begin
 if p_sender is null or p_refresh is null then raise exception 'Missing OAuth credential';end if;
 select token_secret_id into sid from private.crm_email_account where id=1 for update;
 if sid is null then sid:=vault.create_secret(p_refresh,'crm_gmail_refresh_token','Gmail send-only refresh token');else perform vault.update_secret(sid,p_refresh);end if;
 insert into private.crm_email_account values(1,p_sender,sid) on conflict(id) do update set sender=excluded.sender,token_secret_id=excluded.token_secret_id;
 update public.crm_settings set delivery_enabled=false where id=1;
end $$;
create or replace function public.crm_oauth_get() returns jsonb language sql security definer set search_path='' as $$
 select jsonb_build_object('sender',a.sender,'refresh_token',s.decrypted_secret) from private.crm_email_account a join vault.decrypted_secrets s on s.id=a.token_secret_id where a.id=1
$$;
revoke all on function public.crm_oauth_start(),public.crm_oauth_consume(uuid),public.crm_oauth_save(text,text),public.crm_oauth_get() from public,anon,authenticated;
grant execute on function public.crm_oauth_start(),public.crm_oauth_consume(uuid),public.crm_oauth_save(text,text),public.crm_oauth_get() to service_role;
-- Purpose-specific scheduler credential, never returned by a public API.
do $$begin if not exists(select 1 from vault.secrets where name='crm_scheduler_token') then perform vault.create_secret(gen_random_uuid()::text||gen_random_uuid()::text,'crm_scheduler_token','CRM worker only');end if;end$$;
create or replace function public.crm_verify_scheduler(p_token text) returns boolean language sql security definer set search_path='' as $$
 select coalesce((select decrypted_secret=p_token from vault.decrypted_secrets where name='crm_scheduler_token'),false)
$$;
revoke all on function public.crm_verify_scheduler(text) from public,anon,authenticated;
grant execute on function public.crm_verify_scheduler(text) to service_role;
create extension if not exists pg_cron;
create extension if not exists pg_net;
-- No network request when sending is paused. Only this function can retrieve the scoped scheduler secret.
create or replace function private.crm_schedule_worker() returns void language plpgsql security definer set search_path='' as $$
begin
 if (select delivery_enabled from public.crm_settings where id=1) then
 perform net.http_post(url:='https://hgywgkqybsidhmnmhsnv.supabase.co/functions/v1/crm-mailer',body:='{"action":"dispatch"}'::jsonb,headers:=jsonb_build_object('Content-Type','application/json','x-crm-scheduler',(select decrypted_secret from vault.decrypted_secrets where name='crm_scheduler_token')),timeout_milliseconds:=10000);
 end if;
end $$;
revoke all on function private.crm_schedule_worker() from public,anon,authenticated;
select cron.schedule('jmitchell-crm-mailer','*/5 * * * *','select private.crm_schedule_worker()');
-- Gmail sends don't support provider idempotency. An interrupted claim must not silently resend.
create or replace function public.crm_claim_deliveries() returns setof public.crm_deliveries language plpgsql security definer set search_path='' as $$
begin
 if not (select delivery_enabled from public.crm_settings where id=1) then return; end if;
 update public.crm_deliveries set status='skipped',last_error='Expired before delivery' where status='queued' and created_at<now()-interval '3 days';
 update public.crm_deliveries set status='failed',last_error='Send outcome unknown. Check Gmail Sent before manually contacting this buyer.' where status='sending' and claimed_at<now()-interval '10 minutes';
 return query with work as (
 select d.id from public.crm_deliveries d where d.attempts<3 and d.created_at>=now()-interval '3 days' and d.status='queued' and d.next_attempt<=now()
 order by d.created_at limit 10 for update skip locked
 ) update public.crm_deliveries d set status='sending',attempts=d.attempts+1,claimed_at=now(),first_attempt=coalesce(d.first_attempt,now()) from work where d.id=work.id returning d.*;
end $$;
-- Normalize common stage terminology without allowing a stage-restricted group to match unknown stages.
create or replace function private.crm_stage_match(wanted text,actual text) returns boolean language sql immutable set search_path='' as $$
 select case when trim(wanted)='' then true when trim(coalesce(actual,''))='' then false
 when lower(trim(wanted)) ~ '^(p1|1st|first|first period|1st period)$' then lower(actual) ~ '(^|[^a-z0-9])(p1|1st|first)([^a-z0-9]|$)'
 when lower(trim(wanted)) ~ '^(p2|2nd|second|second period|2nd period)$' then lower(actual) ~ '(^|[^a-z0-9])(p2|2nd|second)([^a-z0-9]|$)'
 when lower(trim(wanted)) ~ '^(p3|3rd|third|third period|3rd period)$' then lower(actual) ~ '(^|[^a-z0-9])(p3|3rd|third)([^a-z0-9]|$)'
 else position(lower(wanted) in lower(actual))>0 end
$$;
create or replace function private.crm_match(c public.crm_contacts,l public.cattle_listings) returns boolean language sql stable set search_path='' as $$
select c.email_status='opted_in' and c.alerts_enabled and c.pipeline<>'inactive' and c.email is not null and l.status='available'
and (c.match_all or cardinality(c.categories)>0 or c.breed<>'' or c.stage<>'' or c.age_contains<>'' or c.min_head is not null or c.max_head is not null)
and (cardinality(c.categories)=0 or c.categories && (coalesce(l.tags,'{}')||array[l.category]) or ('bred'=any(c.categories) and (l.category in ('bred-cows','bred-heifers') or l.tags && array['bred','bred-cows','bred-heifers'])) or ('pairs'=any(c.categories) and l.category='cow-calf-pairs') or ('feeders'=any(c.categories) and l.category='feeder-cattle'))
and (c.breed='' or (nullif(l.breed,'') is not null and position(lower(c.breed) in lower(l.breed))>0))
and private.crm_stage_match(c.stage,l.pregnancy_stage)
and (c.age_contains='' or (nullif(l.age_text,'') is not null and position(lower(c.age_contains) in lower(l.age_text))>0))
and (c.min_head is null or (l.head_count is not null and l.head_count>=c.min_head))
and (c.max_head is null or (l.head_count is not null and l.head_count<=c.max_head))
$$;
