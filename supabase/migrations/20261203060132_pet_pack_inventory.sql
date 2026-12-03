create table public.pet_pack_inventory (
  user_id uuid primary key references auth.users(id) on delete cascade,
  unopened integer not null default 0 check (unopened >= 0)
);
alter table public.pet_pack_inventory enable row level security;
revoke all on public.pet_pack_inventory from anon, authenticated;

create or replace function public.get_pet_packs() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid(); n integer; owned jsonb;
begin
  if u is null then raise exception 'Authentication required'; end if;
  select unopened into n from public.pet_pack_inventory where user_id = u;
  select coalesce(jsonb_agg(outfit_id order by outfit_id), '[]'::jsonb) into owned
    from public.outfit_purchases where user_id = u;
  return jsonb_build_object('unopened', coalesce(n, 0), 'owned', owned);
end $$;

create or replace function public.buy_pet_packs(p_quantity integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid(); b integer; cost integer;
begin
  if u is null then raise exception 'Authentication required'; end if;
  if p_quantity is null or p_quantity not in (1,5,10) then raise exception 'Invalid quantity'; end if;
  cost := p_quantity * 20;
  insert into public.point_wallets(user_id) values(u) on conflict do nothing;
  select balance into b from public.point_wallets where user_id = u for update;
  if b < cost then return jsonb_build_object('status','insufficient','shortfall',cost-b); end if;
  update public.point_wallets set balance = balance-cost where user_id = u;
  insert into public.point_transactions(user_id,amount,reason,reference_id)
    values(u,-cost,'outfit_purchase','pet_pack:' || p_quantity);
  insert into public.pet_pack_inventory(user_id,unopened) values(u,p_quantity)
    on conflict(user_id) do update set unopened = public.pet_pack_inventory.unopened + excluded.unopened;
  return jsonb_build_object('status','ok','balance',b-cost);
end $$;

create or replace function public.open_pet_pack() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid(); n integer; item text; duplicate boolean;
begin
  if u is null then raise exception 'Authentication required'; end if;
  select unopened into n from public.pet_pack_inventory where user_id = u for update;
  if coalesce(n,0) = 0 then return jsonb_build_object('status','empty'); end if;
  item := (array['gold_lb_outfit','gold_lb_shirt','graduation_cap','lb_cap','shades','skull_eyepatch','eyepatch','cowboy_hat','purple_outfit'])[1 + floor(random()*9)::integer];
  select exists(select 1 from public.outfit_purchases where user_id=u and outfit_id=item) into duplicate;
  insert into public.outfit_purchases(user_id,outfit_id) values(u,item) on conflict do nothing;
  update public.pet_pack_inventory set unopened=unopened-1 where user_id=u;
  return jsonb_build_object('status','ok','item',item,'duplicate',duplicate,'unopened',n-1);
end $$;

revoke all on function public.get_pet_packs() from public, anon;
revoke all on function public.buy_pet_packs(integer) from public, anon;
revoke all on function public.open_pet_pack() from public, anon;
grant execute on function public.get_pet_packs(), public.buy_pet_packs(integer), public.open_pet_pack() to authenticated;
