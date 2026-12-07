-- Run after applying migrations on a disposable database. All fixture writes are rolled back.
begin;
insert into auth.users(id) values ('71d892d2-3fb4-44a1-8e02-000000000003');
insert into public.point_wallets(user_id,balance) values ('71d892d2-3fb4-44a1-8e02-000000000003',100) on conflict (user_id) do update set balance=100;
insert into public.pet_pack_inventory(user_id,unopened) values ('71d892d2-3fb4-44a1-8e02-000000000003',11);
insert into public.outfit_purchases(user_id,outfit_id)
select '71d892d2-3fb4-44a1-8e02-000000000003', id from unnest(array[
  'gold_lb_shirt', 'lb_cap', 'eyepatch', 'graduation_cap', 'shades', 'fih_calling_tee',
  'cowboy_hat', 'skull_eyepatch', 'purple_outfit', 'gold_lb_outfit',
  'tree_tee', 'number_one_headband', 'red_dot_headband', 'flower_tee',
  'mustache_and_brows', 'yin_yang_tee', 'pixel_face_tee', 'smiley_cap',
  'santa_hat', 'sombrero', 'rainbow_tote', 'red_skull_hat', 'ruby_crown'
]) as items(id);
select set_config('request.jwt.claim.sub','71d892d2-3fb4-44a1-8e02-000000000003',true);
set local role authenticated;
do $$
declare result jsonb; total integer;
begin
  begin
    perform public.open_pet_packs_v3(11);
    raise exception 'accepted 11 packs';
  exception when invalid_parameter_value then null;
  end;
  result := public.open_pet_packs_v3(10);
  select sum((reward->>'refund')::integer) into total from jsonb_array_elements(result->'rewards') as items(reward)
    where reward->>'duplicate' = 'true';
  if jsonb_array_length(result->'rewards') is distinct from 10 or total is null
    or (result->>'unopened')::integer is distinct from 1
    or (result->>'balance')::integer is distinct from 100 + total then raise exception 'bad batch: %', result; end if;
  if (select count(*) from public.point_transactions where reason='pack_duplicate') <> 10 then raise exception 'refund count'; end if;
  result := public.open_pet_packs_v3(2);
  if result is distinct from '{"status":"insufficient","unopened":1}'::jsonb
    or (public.get_pet_packs()->>'unopened')::integer is distinct from 1
    or (public.get_pet_gems()->>'balance')::integer is distinct from 100 + total then raise exception 'stale request changed inventory or balance'; end if;
  result := public.open_pet_packs_v3(1);
  if jsonb_array_length(result->'rewards') is distinct from 1 or result->>'unopened' is distinct from '0' then raise exception 'bad single open'; end if;
end $$;
reset role;
do $$ begin
  if has_function_privilege('anon','public.open_pet_packs_v3(integer)','execute') then raise exception 'anon can open packs'; end if;
end $$;
rollback;
