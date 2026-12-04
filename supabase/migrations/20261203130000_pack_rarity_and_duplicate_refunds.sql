set lock_timeout = '5s';
set statement_timeout = '60s';

-- The five tier weights are 16:8:4:2:1, or 51.61%, 25.81%, 12.90%,
-- 6.45%, and 3.23% after normalizing the requested halving pattern.
alter table public.point_transactions drop constraint point_transactions_reason_check;
alter table public.point_transactions add constraint point_transactions_reason_check
  check (reason in ('daily_task', 'outfit_purchase', 'daily_login', 'pack_duplicate'));

-- No art exists for this legacy item. Keep old ownership records intact.
delete from public.pet_costumes where id = 'beach_hat';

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
    choices := array['gold_lb_shirt', 'lb_cap', 'eyepatch'];
  elsif tier_roll < 24 then
    rarity := 'uncommon';
    choices := array['graduation_cap', 'shades', 'fih_calling_tee'];
  elsif tier_roll < 28 then
    rarity := 'rare';
    choices := array['cowboy_hat', 'skull_eyepatch'];
  elsif tier_roll < 30 then
    rarity := 'epic';
    choices := array['purple_outfit'];
  else
    rarity := 'legendary';
    choices := array['gold_lb_outfit'];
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

revoke all on function public.open_pet_pack_v2() from public, anon, authenticated;
grant execute on function public.open_pet_pack_v2() to authenticated;
