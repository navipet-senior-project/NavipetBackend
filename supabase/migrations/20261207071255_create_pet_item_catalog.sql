create table public.pet_item_catalog (
  item_id text primary key check (item_id ~ '^[a-z][a-z0-9_]{0,63}$'),
  name text not null check (btrim(name) <> ''),
  category text not null check (category in ('hats', 'clothes', 'accessories')),
  item_type text not null check (item_type in ('pack', 'legacy', 'retired')),
  rarity text check (rarity in ('common', 'uncommon', 'rare', 'epic', 'legendary')),
  storage_bucket text not null default 'navipet-art' check (btrim(storage_bucket) <> ''),
  storage_path text check (btrim(storage_path) <> ''),
  check (item_type <> 'pack' or rarity is not null),
  check (item_type = 'retired' or storage_path is not null)
);

alter table public.pet_item_catalog enable row level security;
revoke all on public.pet_item_catalog from public, anon, authenticated;
grant select on public.pet_item_catalog to authenticated;
create policy "Signed-in users can read the pet item catalog"
  on public.pet_item_catalog for select to authenticated using (true);

comment on table public.pet_item_catalog is
  'Costume metadata and Storage references for pack items, legacy aliases, and retired IDs.';
comment on column public.pet_item_catalog.item_id is
  'Stable item key shared with ownership, wardrobe, pack rewards, and Flutter. Coordinate renames across those references.';
comment on column public.pet_item_catalog.storage_path is
  'Object path relative to storage_bucket. May be null for retired items with no artwork.';

insert into public.pet_item_catalog (item_id, name, category, item_type, rarity, storage_path) values
  -- Hats
  ('beach_hat', 'Beach Hat', 'hats', 'retired', null, null),
  ('cowboy_hat', 'Cowboy Hat', 'hats', 'pack', 'rare', 'navipet-9.png'),
  ('grad_cap', 'Graduation Cap', 'hats', 'legacy', null, 'navipet-4.png'),
  ('graduation_cap', 'Graduation Cap', 'hats', 'pack', 'uncommon', 'navipet-4.png'),
  ('lb_cap', 'LB Cap', 'hats', 'pack', 'common', 'navipet-5.png'),
  ('number_one_headband', 'Number One Headband', 'hats', 'pack', 'common', 'navipet-17.png'),
  ('red_dot_headband', 'Red Dot Headband', 'hats', 'pack', 'common', 'navipet-18.png'),
  ('red_skull_hat', 'Red Skull Hat', 'hats', 'pack', 'epic', 'navipet-13.png'),
  ('ruby_crown', 'Ruby Crown', 'hats', 'pack', 'legendary', 'navipet-19.png'),
  ('santa_hat', 'Santa Hat', 'hats', 'pack', 'rare', 'navipet-14.png'),
  ('smiley_cap', 'Smiley Cap', 'hats', 'pack', 'uncommon', 'navipet-24.png'),
  ('sombrero', 'Sombrero', 'hats', 'pack', 'rare', 'navipet-15.png'),
  -- Clothes
  ('csulb_tee', 'CSULB Tee', 'clothes', 'legacy', null, 'navipet-3.png'),
  ('fih_calling_tee', 'Bay Is Calling Tee', 'clothes', 'pack', 'uncommon', 'navipet-11.png'),
  ('flower_tee', 'Flower Tee', 'clothes', 'pack', 'common', 'navipet-23.png'),
  ('gold_lb_outfit', 'Sports Outfit', 'clothes', 'pack', 'legendary', 'navipet-2.png'),
  ('gold_lb_shirt', 'Gold LB Shirt', 'clothes', 'pack', 'common', 'navipet-3.png'),
  ('pixel_face_tee', 'Pixel Face Tee', 'clothes', 'pack', 'uncommon', 'navipet-22.png'),
  ('purple_outfit', 'Gym Outfit', 'clothes', 'pack', 'epic', 'navipet-10.png'),
  ('tree_tee', 'Tree Tee', 'clothes', 'pack', 'common', 'navipet-16.png'),
  ('yin_yang_tee', 'Yin Yang Tee', 'clothes', 'pack', 'uncommon', 'navipet-21.png'),
  -- Accessories
  ('eyepatch', 'Eyepatch', 'accessories', 'pack', 'common', 'navipet-8.png'),
  ('mustache_and_brows', 'Mustache and Brows', 'accessories', 'pack', 'uncommon', 'navipet-12.png'),
  ('rainbow_tote', 'Rainbow Tote', 'accessories', 'pack', 'rare', 'navipet-20.png'),
  ('shades', 'Shades', 'accessories', 'pack', 'uncommon', 'navipet-6.png'),
  ('skull_eyepatch', 'Skull Eyepatch', 'accessories', 'pack', 'rare', 'navipet-7.png');
