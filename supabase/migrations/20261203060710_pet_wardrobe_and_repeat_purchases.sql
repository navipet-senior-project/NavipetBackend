create table public.pet_wardrobe (
  user_id uuid not null default auth.uid(),
  category text not null,
  outfit_id text not null,
  primary key (user_id, category),
  foreign key (user_id, outfit_id) references public.outfit_purchases(user_id, outfit_id) on delete cascade,
  check (
    (category = 'hats' and outfit_id in ('graduation_cap','lb_cap','cowboy_hat','grad_cap','beach_hat'))
    or (category = 'clothes' and outfit_id in ('gold_lb_outfit','gold_lb_shirt','purple_outfit','csulb_tee'))
    or (category = 'accessories' and outfit_id in ('shades','skull_eyepatch','eyepatch'))
  )
);
alter table public.pet_wardrobe enable row level security;
revoke all on public.pet_wardrobe from public, anon, authenticated;
grant select, insert, update, delete on public.pet_wardrobe to authenticated;
create policy "Manage own wardrobe" on public.pet_wardrobe
  for all to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Existing wallet transactions require a distinct reference for each purchase.
create or replace function public.buy_pet_packs(p_quantity integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  player_id uuid := auth.uid();
  current_balance integer;
  pack_cost integer;
  remaining integer;
begin
  if player_id is null then raise exception 'Authentication required'; end if;
  if p_quantity is null or p_quantity not in (1,5,10) then raise exception 'Invalid quantity'; end if;
  pack_cost := p_quantity * 20;
  insert into public.point_wallets(user_id) values(player_id) on conflict do nothing;
  select balance into current_balance from public.point_wallets where user_id = player_id for update;
  if current_balance < pack_cost then
    return jsonb_build_object('status','insufficient','shortfall',pack_cost-current_balance);
  end if;
  update public.point_wallets set balance = balance-pack_cost where user_id = player_id;
  insert into public.point_transactions(user_id,amount,reason,reference_id)
    values(player_id,-pack_cost,'outfit_purchase','pet_pack:' || gen_random_uuid());
  insert into public.pet_pack_inventory(user_id,unopened) values(player_id,p_quantity)
    on conflict(user_id) do update set unopened = public.pet_pack_inventory.unopened + excluded.unopened
    returning unopened into remaining;
  return jsonb_build_object('status','ok','balance',current_balance-pack_cost,'unopened',remaining);
end $$;
