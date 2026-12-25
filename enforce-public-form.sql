-- Run AFTER protected frontend is live; closes every direct public submission bypass.
drop policy if exists "Public can join buyer list" on public.buyer_requests;
drop policy if exists "public join buyer list" on public.buyer_subscribers;
drop policy if exists "public submit leads" on public.leads;
revoke insert on public.buyer_requests,public.buyer_subscribers,public.leads from anon,public;
revoke execute on function public.crm_website_optin(text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.crm_website_optin(text,text,text,text,text,text) to service_role;
