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
select '71d892d2-3fb4-44a1-8e02-000000000001', item_id from public.pet_item_catalog;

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
    select tier.duplicate_refund into expected_refund
    from public.pet_rarity_tiers as tier
    join public.pet_item_catalog as item on item.rarity = tier.rarity
    where item.item_id = result->>'item' and tier.rarity = result->>'rarity';
    if expected_refund is null or result->>'duplicate' is distinct from 'true'
      or (result->>'refund')::integer is distinct from expected_refund then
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

reset role;
-- Only two tiers have items. Give the empty epic tier a higher weight than either.
delete from public.pet_item_catalog;
insert into public.pet_item_catalog (item_id, name, category, rarity, storage_path) values
  ('test_catalog_hat', 'Catalog Hat', 'hats', 'rare', 'test_hat.png'),
  ('test_catalog_tee', 'Catalog Tee', 'clothes', 'common', 'test_tee.png');
update public.pet_rarity_tiers set weight = 1000000000 where rarity in ('rare', 'epic');
update public.pet_rarity_tiers set duplicate_refund = 13 where rarity = 'rare';
update public.pet_rarity_tiers set duplicate_refund = 0 where rarity = 'common';

insert into public.outfit_purchases (user_id, outfit_id)
select '71d892d2-3fb4-44a1-8e02-000000000002', item_id
from unnest(array['csulb_tee', 'grad_cap', 'beach_hat', 'test_catalog_hat', 'test_catalog_tee']) as items(item_id);
update public.pet_pack_inventory set unopened = 3 where user_id = '71d892d2-3fb4-44a1-8e02-000000000002';

set local role authenticated;
do $$
declare
  result jsonb;
  player_id uuid := auth.uid();
begin
  insert into public.pet_wardrobe (category, outfit_id) values
    ('clothes', 'csulb_tee'), ('hats', 'grad_cap');
  update public.pet_wardrobe set outfit_id = 'beach_hat' where user_id = player_id and category = 'hats';
  update public.pet_wardrobe set outfit_id = 'test_catalog_hat' where user_id = player_id and category = 'hats';

  begin
    update public.pet_wardrobe set outfit_id = 'test_catalog_hat' where user_id = player_id and category = 'clothes';
    raise exception 'accepted catalog item in wrong category';
  exception when check_violation then null;
  end;
  begin
    update public.pet_wardrobe set outfit_id = 'csulb_tee' where user_id = player_id and category = 'hats';
    raise exception 'accepted legacy item in wrong category';
  exception when check_violation then null;
  end;

  perform setseed(0.5);
  result := public.open_pet_pack_v2();
  if result is distinct from '{"status":"ok","item":"test_catalog_hat","rarity":"rare","duplicate":true,"refund":13,"balance":113,"unopened":2}'::jsonb then
    raise exception 'expected a catalog draw from the weighted rare tier: %', result;
  end if;
end $$;

reset role;
update public.pet_rarity_tiers set weight = 1000000000 where rarity = 'common';
update public.pet_rarity_tiers set weight = 1 where rarity = 'rare';
set local role authenticated;
do $$
declare result jsonb;
begin
  perform setseed(0.5);
  result := public.open_pet_pack_v2();
  if result is distinct from '{"status":"ok","item":"test_catalog_tee","rarity":"common","duplicate":true,"refund":0,"balance":113,"unopened":1}'::jsonb then
    raise exception 'expected the weight change to pick common with no refund: %', result;
  end if;
  if (select count(*) from public.point_transactions where reason = 'pack_duplicate') <> 1 then
    raise exception 'zero refund wrote a ledger entry';
  end if;
end $$;

reset role;
delete from public.pet_item_catalog;
set local role authenticated;
do $$
begin
  begin
    perform public.open_pet_pack_v2();
    raise exception 'empty catalog did not raise';
  exception when raise_exception then
    if sqlerrm <> 'No pet pack rewards available' then raise; end if;
  end;
  if (public.get_pet_packs()->>'unopened')::integer is distinct from 1
    or (public.get_pet_gems()->>'balance')::integer is distinct from 113 then
    raise exception 'empty catalog changed inventory or wallet';
  end if;
end $$;

reset role;
do $$
begin
  if not has_function_privilege('authenticated', 'public.open_pet_pack_v2()', 'execute')
    or has_function_privilege('anon', 'public.open_pet_pack_v2()', 'execute') then
    raise exception 'unexpected v2 draw grants';
  end if;
  if not has_table_privilege('authenticated', 'public.pet_rarity_tiers', 'select')
    or has_table_privilege('authenticated', 'public.pet_rarity_tiers', 'insert,update,delete,truncate,references,trigger')
    or has_table_privilege('anon', 'public.pet_rarity_tiers', 'select') then
    raise exception 'unexpected rarity table grants';
  end if;
end $$;
rollback;
