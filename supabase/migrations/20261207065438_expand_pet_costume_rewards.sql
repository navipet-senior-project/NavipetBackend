set lock_timeout = '5s';
set statement_timeout = '60s';

-- Apply after the Flutter catalog can render these item IDs and rarities.
alter table public.pet_wardrobe
  drop constraint pet_wardrobe_check,
  add constraint pet_wardrobe_check check (
    (category = 'hats' and outfit_id in (
      'graduation_cap', 'lb_cap', 'cowboy_hat', 'grad_cap', 'beach_hat',
      'red_skull_hat', 'santa_hat', 'sombrero', 'number_one_headband',
      'red_dot_headband', 'ruby_crown', 'smiley_cap'
    ))
    or (category = 'clothes' and outfit_id in (
      'gold_lb_outfit', 'gold_lb_shirt', 'purple_outfit', 'csulb_tee', 'fih_calling_tee',
      'tree_tee', 'yin_yang_tee', 'pixel_face_tee', 'flower_tee'
    ))
    or (category = 'accessories' and outfit_id in (
      'shades', 'skull_eyepatch', 'eyepatch', 'mustache_and_brows', 'rainbow_tote'
    ))
  );

-- The existing batch RPC uses this same draw for each pack.
create or replace function public.open_pet_pack_v2() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  player_id uuid := (select auth.uid());
  remaining integer;
  current_balance integer;
  tier_roll integer;
  rarity text;
  reward text;
  choices text[];
  inserted integer;
  refund integer := 0;
begin
  if player_id is null then raise exception 'Authentication required'; end if;

  -- Match buy_pet_packs lock order: wallet before inventory.
  insert into public.point_wallets(user_id) values(player_id) on conflict do nothing;
  select balance into current_balance from public.point_wallets
    where user_id = player_id for update;
  select unopened into remaining from public.pet_pack_inventory
    where user_id = player_id for update;
  if coalesce(remaining, 0) = 0 then
    return jsonb_build_object('status', 'empty');
  end if;

  tier_roll := floor(random() * 31)::integer;
  if tier_roll < 16 then
    rarity := 'common';
    choices := array[
      'gold_lb_shirt', 'lb_cap', 'eyepatch',
      'tree_tee', 'number_one_headband', 'red_dot_headband', 'flower_tee'
    ];
  elsif tier_roll < 24 then
    rarity := 'uncommon';
    choices := array[
      'graduation_cap', 'shades', 'fih_calling_tee',
      'mustache_and_brows', 'yin_yang_tee', 'pixel_face_tee', 'smiley_cap'
    ];
  elsif tier_roll < 28 then
    rarity := 'rare';
    choices := array[
      'cowboy_hat', 'skull_eyepatch',
      'santa_hat', 'sombrero', 'rainbow_tote'
    ];
  elsif tier_roll < 30 then
    rarity := 'epic';
    choices := array[
      'purple_outfit',
      'red_skull_hat'
    ];
  else
    rarity := 'legendary';
    choices := array[
      'gold_lb_outfit',
      'ruby_crown'
    ];
  end if;
  reward := choices[1 + floor(random() * cardinality(choices))::integer];

  insert into public.outfit_purchases(user_id, outfit_id) values(player_id, reward)
    on conflict do nothing;
  get diagnostics inserted = row_count;
  update public.pet_pack_inventory set unopened = unopened - 1
    where user_id = player_id;

  if inserted = 0 then
    refund := case rarity
      when 'common' then 2
      when 'uncommon' then 4
      when 'rare' then 6
      when 'epic' then 10
      else 20 end;
    update public.point_wallets set balance = balance + refund
      where user_id = player_id returning balance into current_balance;
    insert into public.point_transactions(user_id, amount, reason, reference_id)
      values(player_id, refund, 'pack_duplicate', 'pet_pack:' || gen_random_uuid());
  end if;

  return jsonb_build_object(
    'status', 'ok', 'item', reward, 'rarity', rarity,
    'duplicate', inserted = 0, 'refund', refund,
    'balance', current_balance, 'unopened', remaining - 1
  );
end $$;
