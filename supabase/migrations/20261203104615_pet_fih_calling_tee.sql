alter table public.pet_wardrobe drop constraint pet_wardrobe_check;
alter table public.pet_wardrobe add constraint pet_wardrobe_check check (
  (category = 'hats' and outfit_id in ('graduation_cap', 'lb_cap', 'cowboy_hat', 'grad_cap', 'beach_hat'))
  or (category = 'clothes' and outfit_id in ('gold_lb_outfit', 'gold_lb_shirt', 'purple_outfit', 'csulb_tee', 'fih_calling_tee'))
  or (category = 'accessories' and outfit_id in ('shades', 'skull_eyepatch', 'eyepatch'))
);

-- The old pack function stays available for clients that cannot display the tee.
create function public.open_pet_pack_v2() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  player_id uuid := auth.uid();
  remaining integer;
  reward text;
  inserted integer;
  rewards constant text[] := array[
    'gold_lb_outfit', 'gold_lb_shirt', 'graduation_cap', 'lb_cap', 'shades',
    'skull_eyepatch', 'eyepatch', 'cowboy_hat', 'purple_outfit', 'fih_calling_tee'
  ];
begin
  if player_id is null then raise exception 'Authentication required'; end if;
  select unopened into remaining from public.pet_pack_inventory
    where user_id = player_id for update;
  if coalesce(remaining, 0) = 0 then return jsonb_build_object('status', 'empty'); end if;
  reward := rewards[1 + floor(random() * cardinality(rewards))::integer];
  insert into public.outfit_purchases(user_id, outfit_id) values(player_id, reward)
    on conflict do nothing;
  get diagnostics inserted = row_count;
  update public.pet_pack_inventory set unopened = unopened - 1 where user_id = player_id;
  return jsonb_build_object(
    'status', 'ok', 'item', reward, 'duplicate', inserted = 0, 'unopened', remaining - 1
  );
end $$;

revoke all on function public.open_pet_pack_v2() from public, anon, authenticated;
grant execute on function public.open_pet_pack_v2() to authenticated;
