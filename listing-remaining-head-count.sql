-- Applied migration: preserve the initial/known original group size separately.
alter table public.cattle_listings add column if not exists original_head_count integer;
alter table public.cattle_listings add constraint cattle_listings_original_head_count_check check (original_head_count is null or original_head_count > 0);
alter table public.cattle_listings drop constraint cattle_listings_head_count_check;
alter table public.cattle_listings add constraint cattle_listings_head_count_check check (head_count is null or head_count > 0 or (head_count = 0 and status = 'sold'));
comment on column public.cattle_listings.original_head_count is 'Original/latest known group size before partial sales. NULL on legacy listings until first edited.';
comment on column public.cattle_listings.head_count is 'Current remaining head count; zero is permitted only for sold listings. Legacy sold listings may retain historical positive counts.';
