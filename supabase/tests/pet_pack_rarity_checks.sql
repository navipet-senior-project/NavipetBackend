-- Run on a disposable database after applying migrations, using psql -v ON_ERROR_STOP=1.
begin;
insert into auth.users(id) values
  ('71d892d2-3fb4-44a1-8e02-000000000001'),
  ('71d892d2-3fb4-44a1-8e02-000000000002');
insert into public.point_wallets(user_id, balance) values
  ('71d892d2-3fb4-44a1-8e02-000000000001', 100),
  ('71d892d2-3fb4-44a1-8e02-000000000002', 100);
insert into public.pet_pack_inventory(user_id, unopened) values
  ('71d892d2-3fb4-44a1-8e02-000000000001', 10),
  ('71d892d2-3fb4-44a1-8e02-000000000002', 1);
insert into public.outfit_purchases(user_id, outfit_id)
select '71d892d2-3fb4-44a1-8e02-000000000001', id from (values
  ('gold_lb_shirt'), ('lb_cap'), ('eyepatch'), ('graduation_cap'),
  ('shades'), ('fih_calling_tee'), ('cowboy_hat'), ('skull_eyepatch'),
  ('purple_outfit'), ('gold_lb_outfit'),
  ('tree_tee'), ('number_one_headband'), ('red_dot_headband'), ('flower_tee'),
  ('mustache_and_brows'), ('yin_yang_tee'), ('pixel_face_tee'), ('smiley_cap'),
  ('santa_hat'), ('sombrero'), ('rainbow_tote'), ('red_skull_hat'), ('ruby_crown')
) as items(id);

select set_config('request.jwt.claim.sub', '71d892d2-3fb4-44a1-8e02-000000000001', true);
set local role authenticated;
do $$
declare
  result jsonb;
  expected_refund integer;
  current_balance integer := 100;
begin
  for draw in 1..10 loop
    result := public.open_pet_pack_v2();
    expected_refund := case result->>'rarity'
      when 'common' then 2 when 'uncommon' then 4 when 'rare' then 6
      when 'epic' then 10 when 'legendary' then 20 else -1 end;
    if expected_refund < 0 or result->>'duplicate' <> 'true'
      or (result->>'refund')::integer <> expected_refund then
      raise exception 'invalid duplicate reward: %', result;
    end if;
    current_balance := current_balance + expected_refund;
    if (result->>'balance')::integer <> current_balance
      or (result->>'unopened')::integer <> 10 - draw then
      raise exception 'balance or inventory mismatch: %', result;
    end if;
  end loop;
  if public.open_pet_pack_v2()->>'status' <> 'empty' then
    raise exception 'empty inventory still opened';
  end if;
  if (select count(*) from public.point_transactions
      where user_id = '71d892d2-3fb4-44a1-8e02-000000000001'
        and reason = 'pack_duplicate') <> 10 then
    raise exception 'missing duplicate refund transactions';
  end if;
end $$;

select set_config('request.jwt.claim.sub', '71d892d2-3fb4-44a1-8e02-000000000002', true);
do $$
declare result jsonb;
begin
  result := public.open_pet_pack_v2();
  if result->>'duplicate' <> 'false' or (result->>'refund')::integer <> 0
    or (result->>'balance')::integer <> 100 then
    raise exception 'first copy refunded: %', result;
  end if;
end $$;
rollback;
