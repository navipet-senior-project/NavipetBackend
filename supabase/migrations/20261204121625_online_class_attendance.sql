create table public.online_class_sessions (
  user_id uuid not null references auth.users(id) on delete cascade,
  class_id uuid not null references public.classes(id) on delete cascade,
  task_date date not null,
  scheduled_start_at timestamptz not null,
  started_at timestamptz not null,
  ends_at timestamptz not null,
  primary key (user_id, class_id, task_date),
  check (scheduled_start_at <= started_at and started_at < ends_at)
);

create index online_class_sessions_class_id_idx on public.online_class_sessions(class_id);
alter table public.online_class_sessions enable row level security;
revoke all on public.online_class_sessions from public, anon, authenticated;
grant select on public.online_class_sessions to authenticated;
create policy online_class_sessions_read_own on public.online_class_sessions
  for select to authenticated using (user_id = (select auth.uid()));

create function public.start_online_class_session(p_class_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_now timestamptz := now();
  v_local timestamp := v_now at time zone 'America/Los_Angeles';
  v_class public.classes%rowtype;
  v_start timestamptz;
  v_end timestamptz;
  v_session public.online_class_sessions%rowtype;
begin
  if v_user is null then raise exception 'Sign in to start an online class'; end if;
  select * into v_class from public.classes
    where id = p_class_id and user_id = v_user for share;
  if not found or not v_class.is_online
     or not (extract(isodow from v_local)::integer = any(v_class.weekdays)) then
    return null;
  end if;

  v_start := (v_local::date + v_class.start_time) at time zone 'America/Los_Angeles';
  v_end := (v_local::date + v_class.end_time) at time zone 'America/Los_Angeles';
  if v_now < v_start or v_now >= v_end then return null; end if;

  insert into public.online_class_sessions
    (user_id, class_id, task_date, scheduled_start_at, started_at, ends_at)
  values (v_user, p_class_id, v_local::date, v_start, v_now, v_end)
  on conflict (user_id, class_id, task_date) do update
    set scheduled_start_at = excluded.scheduled_start_at,
        started_at = excluded.started_at,
        ends_at = excluded.ends_at
    where online_class_sessions.scheduled_start_at <> excluded.scheduled_start_at
       or online_class_sessions.ends_at <> excluded.ends_at;
  select * into v_session from public.online_class_sessions
    where user_id = v_user and class_id = p_class_id and task_date = v_local::date;
  return jsonb_build_object('started_at', v_session.started_at, 'ends_at', v_session.ends_at);
end;
$$;

revoke all on function public.start_online_class_session(uuid) from public, anon, authenticated;
grant execute on function public.start_online_class_session(uuid) to authenticated;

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
    v_reward := 10;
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


create function public.get_today_online_class_sessions()
returns table (class_id uuid, started_at timestamptz, ends_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select s.class_id, s.started_at, s.ends_at
  from public.online_class_sessions s
  join public.classes c on c.id = s.class_id and c.user_id = s.user_id
  where s.user_id = (select auth.uid())
    and s.task_date = (now() at time zone 'America/Los_Angeles')::date
    and c.is_online
    and extract(isodow from s.task_date)::integer = any(c.weekdays)
    and s.scheduled_start_at = ((s.task_date + c.start_time) at time zone 'America/Los_Angeles')
    and s.ends_at = ((s.task_date + c.end_time) at time zone 'America/Los_Angeles');
$$;

revoke all on function public.get_today_online_class_sessions() from public, anon, authenticated;
grant execute on function public.get_today_online_class_sessions() to authenticated;
