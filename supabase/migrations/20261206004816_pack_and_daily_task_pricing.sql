-- Prospective pricing only. Existing wallet balances and task ledger entries
-- keep their original amounts. The 50-gem daily cap and attendance checks apply.
set lock_timeout = '5s';
set statement_timeout = '60s';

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
  pack_cost := case p_quantity when 1 then 50 when 5 then 200 when 10 then 400 end;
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

create or replace function public.claim_daily_task(
  p_class_id uuid,
  p_kind text,
  p_latitude double precision default null,
  p_longitude double precision default null
) returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_class public.classes%rowtype;
  v_now timestamp := now() at time zone 'America/Los_Angeles';
  v_today date := v_now::date;
  v_weekday integer := extract(isodow from v_now);
  -- Seconds since midnight; plain time arithmetic would wrap at 00:00.
  v_secs integer := extract(epoch from v_now::time);
  v_reward integer;
  v_balance integer;
  v_inserted integer;
  v_earned_today integer;
begin
  if v_user is null then raise exception 'Sign in to claim points'; end if;
  select * into v_class from public.classes where id = p_class_id and user_id = v_user;
  if not found then raise exception 'Class not found'; end if;

  if p_kind = 'attend' and not v_class.is_online and v_weekday = any(v_class.weekdays) then
    if v_secs < extract(epoch from v_class.start_time) - 900 or
       v_secs > extract(epoch from v_class.end_time) + 900 then
      raise exception 'Class check-in is outside the scheduled time';
    end if;
    if p_latitude is null or p_longitude is null or
       p_latitude < -90 or p_latitude > 90 or p_longitude < -180 or p_longitude > 180 or
       6371000 * 2 * asin(least(1, sqrt(
         power(sin(radians((v_class.latitude - p_latitude) / 2)), 2) +
         cos(radians(p_latitude)) * cos(radians(v_class.latitude)) *
         power(sin(radians((v_class.longitude - p_longitude) / 2)), 2)
       ))) > 150 then
      raise exception 'Outside the class check-in area';
    end if;
    v_reward := 5;
  elsif p_kind = 'attend_online' and v_class.is_online and v_weekday = any(v_class.weekdays) then
    if not exists (
      select 1 from public.online_class_sessions s
      where s.user_id = v_user and s.class_id = p_class_id and s.task_date = v_today
        and s.scheduled_start_at = ((v_today + v_class.start_time) at time zone 'America/Los_Angeles')
        and s.ends_at = ((v_today + v_class.end_time) at time zone 'America/Los_Angeles')
        and least(now(), s.ends_at) - s.started_at >= interval '30 minutes'
    ) then
      raise exception 'At least 30 minutes of scheduled online attendance are required';
    end if;
    v_reward := 5;
  elsif p_kind = 'prepare' and not exists (
    select 1 from public.classes c where c.user_id = v_user and v_weekday = any(c.weekdays)
  ) and p_class_id in (
    select c.id from public.classes c where c.user_id = v_user order by c.start_time, c.id limit 3
  ) then
    v_reward := 5;
  else
    raise exception 'Task is not scheduled today';
  end if;

  insert into public.point_wallets (user_id) values (v_user) on conflict do nothing;
  select balance into v_balance from public.point_wallets where user_id = v_user for update;

  -- The ledger is the idempotency key: task_completions is client-deletable, so it
  -- must not be what decides whether a claim already paid out.
  insert into public.point_transactions (user_id, amount, reason, reference_id)
  values (v_user, v_reward, 'daily_task', p_class_id::text || '|' || v_today || '|' || p_kind)
  on conflict (user_id, reason, reference_id) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then return v_balance; end if;

  -- Includes the row just inserted, so this is (earned before + v_reward) > 50.
  select coalesce(sum(amount), 0) into v_earned_today
  from public.point_transactions
  where user_id = v_user and reason in ('daily_task', 'daily_login')
    and (created_at at time zone 'America/Los_Angeles')::date = v_today;
  if v_earned_today > 50 then raise exception 'Daily points limit reached'; end if;

  insert into public.task_completions (user_id, class_id, task_date, task_kind)
  values (v_user, p_class_id, v_today, p_kind)
  on conflict do nothing;
  update public.point_wallets set balance = balance + v_reward
  where user_id = v_user returning balance into v_balance;
  return v_balance;
end;
$$;



create or replace function public.get_pet_packs() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid(); n integer; owned jsonb;
begin
  if u is null then raise exception 'Authentication required'; end if;
  select unopened into n from public.pet_pack_inventory where user_id = u;
  select coalesce(jsonb_agg(outfit_id order by outfit_id), '[]'::jsonb) into owned
    from public.outfit_purchases where user_id = u;
  return jsonb_build_object('unopened', coalesce(n, 0), 'owned', owned, 'packPrices', jsonb_build_object('1', 50, '5', 200, '10', 400));
end $$;


revoke all on function public.buy_pet_packs(integer) from public, anon, authenticated;
revoke all on function public.get_pet_packs() from public, anon, authenticated;
revoke all on function public.claim_daily_task(uuid,text,double precision,double precision) from public, anon, authenticated;
grant execute on function public.buy_pet_packs(integer) to authenticated;
grant execute on function public.get_pet_packs() to authenticated;
grant execute on function public.claim_daily_task(uuid,text,double precision,double precision) to authenticated;
