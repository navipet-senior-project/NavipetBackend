set lock_timeout = '5s';
set statement_timeout = '60s';

create table public.pet_rarity_tiers (
  rarity text primary key check (rarity in ('common', 'uncommon', 'rare', 'epic', 'legendary')),
  weight integer not null check (weight > 0),
  duplicate_refund integer not null check (duplicate_refund >= 0)
);

alter table public.pet_rarity_tiers enable row level security;
revoke all on public.pet_rarity_tiers from public, anon, authenticated;
grant select on public.pet_rarity_tiers to authenticated;
create policy "Signed-in users can read pet rarity tiers"
  on public.pet_rarity_tiers for select to authenticated using (true);

insert into public.pet_rarity_tiers (rarity, weight, duplicate_refund) values
  ('common', 16, 2),
  ('uncommon', 8, 4),
  ('rare', 4, 6),
  ('epic', 2, 10),
  ('legendary', 1, 20);

-- Validate new equips against the catalog and retain the three legacy outfits.
create function public.check_pet_wardrobe_category() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (new.category = 'clothes' and new.outfit_id = 'csulb_tee')
    or (new.category = 'hats' and new.outfit_id in ('grad_cap', 'beach_hat'))
    or exists (
      select 1 from public.pet_item_catalog
      where item_id = new.outfit_id and category = new.category
    ) then
    return new;
  end if;

  raise check_violation using
    message = 'This item does not fit that category.',
    constraint = 'pet_wardrobe_check';
end $$;

alter table public.pet_wardrobe drop constraint pet_wardrobe_check;
create trigger check_pet_wardrobe_category
  before insert or update of category, outfit_id on public.pet_wardrobe
  for each row execute function public.check_pet_wardrobe_category();

-- The batch RPC uses this same draw for each pack.
create or replace function public.open_pet_pack_v2() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  player_id uuid := (select auth.uid());
  remaining integer;
  current_balance integer;
  rarity text;
  reward text;
  duplicate_refund integer;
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

  -- Select the tier and reward in one snapshot of the catalog.
  with eligible_tiers as (
    select tier.rarity, tier.duplicate_refund,
      sum(tier.weight) over (order by tier.rarity) as upper_bound
    from public.pet_rarity_tiers as tier
    where exists (
      select 1 from public.pet_item_catalog as item where item.rarity = tier.rarity
    )
  ), roll as (
    select random() * max(upper_bound) as value from eligible_tiers
  ), chosen_tier as (
    select tier.rarity, tier.duplicate_refund
    from eligible_tiers as tier cross join roll
    where tier.upper_bound > roll.value
    order by tier.upper_bound
    limit 1
  )
  select tier.rarity, tier.duplicate_refund, reward_item.item_id
    into rarity, duplicate_refund, reward
    from chosen_tier as tier
    cross join lateral (
      select item.item_id
      from public.pet_item_catalog as item
      where item.rarity = tier.rarity
      order by random()
      limit 1
    ) as reward_item;
  if not found then raise exception 'No pet pack rewards available'; end if;

  insert into public.outfit_purchases(user_id, outfit_id) values(player_id, reward)
    on conflict do nothing;
  get diagnostics inserted = row_count;
  update public.pet_pack_inventory set unopened = unopened - 1
    where user_id = player_id;

  if inserted = 0 and duplicate_refund > 0 then
    refund := duplicate_refund;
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
