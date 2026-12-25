-- Authenticated users must also belong to the existing allowlisted admin group.
alter policy "admin upload listing media files" on storage.objects with check (bucket_id = 'listing-media' and (select public.crm_is_admin()));
alter policy "admin update listing media files" on storage.objects using (bucket_id = 'listing-media' and (select public.crm_is_admin())) with check (bucket_id = 'listing-media' and (select public.crm_is_admin()));
alter policy "admin delete listing media files" on storage.objects using (bucket_id = 'listing-media' and (select public.crm_is_admin()));
