-- Open the entire batch in one transaction using the same draw and refund rules
-- as a single pack. A stale quantity leaves inventory and rewards untouched.
create function public.open_pet_packs_v3(p_quantity integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  player_id uuid := (select auth.uid());
  available integer;
  draw jsonb;
  rewards jsonb := '[]'::jsonb;
begin
  if player_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_quantity is null or p_quantity not between 1 and 10 then
    raise exception 'Open between 1 and 10 packs at a time.' using errcode = '22023';
  end if;

  -- Match the lock order used by purchases and refunding single opens.
  insert into public.point_wallets(user_id) values(player_id) on conflict do nothing;
  perform 1 from public.point_wallets where user_id = player_id for update;
  select unopened into available from public.pet_pack_inventory
    where user_id = player_id for update;
  if coalesce(available, 0) < p_quantity then
    return jsonb_build_object('status', 'insufficient', 'unopened', coalesce(available, 0));
  end if;

  for i in 1..p_quantity loop
    draw := public.open_pet_pack_v2();
    if draw->>'status' is distinct from 'ok' then
      raise exception 'Pack inventory changed during opening';
    end if;
    rewards := rewards || jsonb_build_array(
      jsonb_build_object('item', draw->'item', 'rarity', draw->'rarity',
        'duplicate', draw->'duplicate', 'refund', draw->'refund')
    );
  end loop;
  return jsonb_build_object('status', 'ok', 'rewards', rewards,
    'balance', draw->'balance', 'unopened', draw->'unopened');
end;
$$;

revoke all on function public.open_pet_packs_v3(integer) from public, anon, authenticated;
grant execute on function public.open_pet_packs_v3(integer) to authenticated;
