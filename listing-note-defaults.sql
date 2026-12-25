-- Private, company-wide reusable text. Existing cattle listings remain untouched.
create table public.listing_note_defaults (
  id integer primary key default 1 check (id = 1),
  vaccination_notes text not null default '',
  nutrition_notes text not null default '',
  updated_at timestamptz not null default now(),
  constraint listing_note_defaults_length check (char_length(vaccination_notes) <= 4000 and char_length(nutrition_notes) <= 4000)
);
alter table public.listing_note_defaults enable row level security;
revoke all on public.listing_note_defaults from anon, authenticated, public;
grant select, insert, update on public.listing_note_defaults to authenticated;
create policy "Admin read listing note defaults" on public.listing_note_defaults for select to authenticated using ((select public.crm_is_admin()));
create policy "Admin insert listing note defaults" on public.listing_note_defaults for insert to authenticated with check ((select public.crm_is_admin()));
create policy "Admin update listing note defaults" on public.listing_note_defaults for update to authenticated using ((select public.crm_is_admin())) with check ((select public.crm_is_admin()));

