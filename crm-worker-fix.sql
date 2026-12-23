create or replace function private.crm_schedule_worker() returns void language plpgsql security definer set search_path='' as $$
begin
 if (select delivery_enabled from public.crm_settings where id=1) then
 perform net.http_post(url:='https://hgywgkqybsidhmnmhsnv.supabase.co/functions/v1/crm-mailer',body:='{"action":"dispatch"}'::jsonb,headers:=jsonb_build_object('Content-Type','application/json','x-crm-scheduler',(select decrypted_secret from vault.decrypted_secrets where name='crm_scheduler_token')),timeout_milliseconds:=90000);
 end if;
end $$;
create or replace function public.crm_claim_deliveries() returns setof public.crm_deliveries language plpgsql security definer set search_path='' as $$
declare allowance int;
begin
 if not (select delivery_enabled from public.crm_settings where id=1) then return; end if;
 perform pg_advisory_xact_lock(309721);
 update public.crm_deliveries set status='skipped',last_error='Expired before delivery' where status='queued' and created_at<now()-interval '3 days';
 update public.crm_deliveries set status='failed',last_error='Send outcome unknown. Check Gmail Sent before manually contacting this buyer.' where status='sending' and claimed_at<now()-interval '10 minutes';
 select greatest(0,100-count(*))::int into allowance from public.crm_deliveries where (sent_at>=now()-interval '24 hours') or (status='sending' and claimed_at>=now()-interval '24 hours');
 if allowance=0 then return;end if;
 return query with work as (
 select d.id from public.crm_deliveries d where d.attempts<3 and d.created_at>=now()-interval '3 days' and d.status='queued' and d.next_attempt<=now()
 order by d.created_at limit least(5,allowance) for update skip locked
 ) update public.crm_deliveries d set status='sending',attempts=d.attempts+1,claimed_at=now(),first_attempt=coalesce(d.first_attempt,now()) from work where d.id=work.id returning d.*;
end $$;
