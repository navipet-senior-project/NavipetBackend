create table public.pet_item_catalog (
  item_id text primary key check (item_id ~ '^[a-z][a-z0-9_]{0,63}$'),
  name text not null check (btrim(name) <> ''),
  category text not null check (category in ('hats', 'clothes', 'accessories')),
  rarity text not null check (rarity in ('common', 'uncommon', 'rare', 'epic', 'legendary')),
  storage_bucket text not null default 'navipet-art' check (btrim(storage_bucket) <> ''),
  storage_path text not null check (btrim(storage_path) <> '')
);

alter table public.pet_item_catalog enable row level security;
revoke all on public.pet_item_catalog from public, anon, authenticated;
grant select on public.pet_item_catalog to authenticated;
create policy "Signed-in users can read the pet item catalog"
  on public.pet_item_catalog for select to authenticated using (true);

comment on table public.pet_item_catalog is
  'Costume metadata and Storage references for pack items.';
comment on column public.pet_item_catalog.item_id is
  'Stable item key shared with ownership, wardrobe, pack rewards, and Flutter. Coordinate renames across those references.';
comment on column public.pet_item_catalog.storage_path is
  'PNG object path relative to storage_bucket.';

insert into public.pet_item_catalog (item_id, name, category, rarity, storage_path) values
  -- Hats
  ('cowboy_hat', 'Cowboy Hat', 'hats', 'rare', 'navipet-9.png'),
  ('graduation_cap', 'Graduation Cap', 'hats', 'uncommon', 'navipet-4.png'),
  ('lb_cap', 'LB Cap', 'hats', 'common', 'navipet-5.png'),
  ('number_one_headband', 'Number One Headband', 'hats', 'common', 'navipet-17.png'),
  ('red_dot_headband', 'Red Dot Headband', 'hats', 'common', 'navipet-18.png'),
  ('red_skull_hat', 'Red Skull Hat', 'hats', 'epic', 'navipet-13.png'),
  ('ruby_crown', 'Ruby Crown', 'hats', 'legendary', 'navipet-19.png'),
  ('santa_hat', 'Santa Hat', 'hats', 'rare', 'navipet-14.png'),
  ('smiley_cap', 'Smiley Cap', 'hats', 'uncommon', 'navipet-24.png'),
  ('sombrero', 'Sombrero', 'hats', 'rare', 'navipet-15.png'),
  -- Clothes
  ('fih_calling_tee', 'Bay Is Calling Tee', 'clothes', 'uncommon', 'navipet-11.png'),
  ('flower_tee', 'Flower Tee', 'clothes', 'common', 'navipet-23.png'),
  ('gold_lb_outfit', 'Sports Outfit', 'clothes', 'legendary', 'navipet-2.png'),
  ('gold_lb_shirt', 'Gold LB Shirt', 'clothes', 'common', 'navipet-3.png'),
  ('pixel_face_tee', 'Pixel Face Tee', 'clothes', 'uncommon', 'navipet-22.png'),
  ('purple_outfit', 'Gym Outfit', 'clothes', 'epic', 'navipet-10.png'),
  ('tree_tee', 'Tree Tee', 'clothes', 'common', 'navipet-16.png'),
  ('yin_yang_tee', 'Yin Yang Tee', 'clothes', 'uncommon', 'navipet-21.png'),
  -- Accessories
  ('eyepatch', 'Eyepatch', 'accessories', 'common', 'navipet-8.png'),
  ('mustache_and_brows', 'Mustache and Brows', 'accessories', 'uncommon', 'navipet-12.png'),
  ('rainbow_tote', 'Rainbow Tote', 'accessories', 'rare', 'navipet-20.png'),
  ('shades', 'Shades', 'accessories', 'uncommon', 'navipet-6.png'),
  ('skull_eyepatch', 'Skull Eyepatch', 'accessories', 'rare', 'navipet-7.png');
