-- Map website-selected cattle tag labels to the exact saved listing tags.
create or replace function private.crm_intake(p_name text,p_email text,p_phone text,p_interest text,p_head text,p_message text,p_source text,p_kind text,p_key text,p_optin boolean default false) returns uuid
language plpgsql security definer set search_path='' as $$
declare cid uuid;e text:=nullif(lower(trim(p_email)),'');ph text:=nullif(trim(p_phone),''); cats text[];n int; selected_tag text; hmin int; hmax int; head_match text[]; 
begin
 if e is not null and (length(e)>254 or e !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then e:=null; end if;
 if e is null and ph is null then return null; end if;
 if e is not null then
   select id into cid from public.crm_contacts where lower(email)=e;
 end if;
 if cid is null and ph is not null and length(regexp_replace(ph,'[^0-9]','','g'))>=7 then
   -- Match a phone-only lead, never merge two different known emails.
   select count(*) into n from public.crm_contacts where regexp_replace(phone,'[^0-9]','','g')=regexp_replace(ph,'[^0-9]','','g') and (e is null or email is null);
   if n=1 then select id into cid from public.crm_contacts where regexp_replace(phone,'[^0-9]','','g')=regexp_replace(ph,'[^0-9]','','g') and (e is null or email is null); end if;
 end if;
 select t->>'id' into selected_tag from public.site_settings ss cross join lateral jsonb_array_elements(case when jsonb_typeof(ss.data->'tags')='array' then ss.data->'tags' else '[]'::jsonb end) t where ss.id=1 and lower(t->>'label')=lower(trim(coalesce(p_interest,''))) limit 1;
 cats:=case when selected_tag is not null then array[selected_tag] when lower(coalesce(p_interest,'')) like '%pair%' then array['pairs'] when lower(coalesce(p_interest,'')) like '%feed%' then array['feeders'] when lower(coalesce(p_interest,'')) like '%bred%' then array['bred'] else '{}'::text[] end;
 -- Conservative head-count parsing: only plain numbers or ranges (not "up to", etc.).
 head_match:=regexp_match(trim(coalesce(p_head,'')),'^([0-9]{1,5})\s*[-–]\s*([0-9]{1,5})(\s*head)?$','i');
 if head_match is not null and head_match[1]::int>0 and head_match[2]::int>=head_match[1]::int then hmin:=head_match[1]::int;hmax:=head_match[2]::int; end if;
 if cid is null then
   insert into public.crm_contacts(name,email,phone,source,categories,criteria_notes,match_all,min_head,max_head)
   values(coalesce(p_name,''),e,ph,coalesce(p_source,'Website'),cats,concat_ws(' · ',nullif(p_head,''),nullif(p_message,'')),lower(coalesce(p_interest,'')) like '%anything%',hmin,hmax)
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
-- Record consent changes without storing unnecessary copies of the recipient address.
create or replace function private.crm_consent_history() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' then
  if new.email_status='opted_in' then insert into public.crm_activity(contact_id,kind,detail) values(new.id,'consent','Opted in: '||coalesce(new.consent_source,'')); end if;
 elsif old.email_status is distinct from new.email_status then
  insert into public.crm_activity(contact_id,kind,detail) values(new.id,'consent',new.email_status||': '||coalesce(new.consent_source,'Permission reset'));
 end if;
 return new;
end $$;
create trigger crm_consent_after after insert or update on public.crm_contacts for each row execute function private.crm_consent_history();
-- Bound automatic sends to 100 per rolling 24 hours; avoid swamping a personal Gmail account.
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
 order by d.created_at limit least(10,allowance) for update skip locked
 ) update public.crm_deliveries d set status='sending',attempts=d.attempts+1,claimed_at=now(),first_attempt=coalesce(d.first_attempt,now()) from work where d.id=work.id returning d.*;
end $$;
