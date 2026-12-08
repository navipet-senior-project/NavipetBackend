set lock_timeout = '5s';
set statement_timeout = '60s';

create or replace function public.classes_validate_time_rules()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.start_time < time '06:00' then
    raise exception 'Class start time must be 6:00 AM or later.'
      using errcode = 'check_violation';
  end if;

  if new.end_time <= new.start_time then
    raise exception 'End time must be later than start time.'
      using errcode = 'check_violation';
  end if;

  if new.end_time > time '23:59:59' then
    raise exception 'Class end time must be 11:59:59 PM or earlier.'
      using errcode = 'check_violation';
  end if;

  if new.end_time - new.start_time < interval '25 minutes' then
    raise exception 'A class must be at least 25 minutes long.'
      using errcode = 'check_violation';
  end if;

  if new.end_time - new.start_time > interval '10 hours' then
    raise exception 'A class cannot be longer than 10 hours.'
      using errcode = 'check_violation';
  end if;

  if exists (
    select 1 from pg_catalog.unnest(new.weekdays) as days(day)
    group by day
    having count(*) > 1
  ) then
    raise exception 'Each meeting day can only be listed once.'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

-- The names put validation before the overlap check in PostgreSQL's trigger order.
drop trigger if exists classes_check_time_rules_insert on public.classes;
create trigger classes_check_time_rules_insert
before insert on public.classes
for each row execute procedure public.classes_validate_time_rules();

-- Clients can submit unchanged schedule fields while editing a legacy row.
drop trigger if exists classes_check_time_rules_update on public.classes;
create trigger classes_check_time_rules_update
before update on public.classes
for each row when (
  (old.start_time, old.end_time, old.weekdays) is distinct from
  (new.start_time, new.end_time, new.weekdays)
)
execute procedure public.classes_validate_time_rules();

create or replace function public.classes_prevent_time_conflict()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  conflicting_course record;
begin
  if cardinality(new.weekdays) = 0 then
    return new;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('classes:' || new.user_id::text, 0));

  select existing.course_code, existing.start_time, existing.end_time
  into conflicting_course
  from public.classes existing
  where existing.user_id = new.user_id
    and existing.id <> new.id
    and existing.weekdays && new.weekdays
    and existing.start_time < new.end_time
    and existing.end_time > new.start_time
  order by existing.start_time, existing.id
  limit 1;

  if found then
    raise exception 'Class time overlaps with % (%–%).',
      conflicting_course.course_code,
      pg_catalog.to_char(conflicting_course.start_time, 'FMHH12:MI AM'),
      pg_catalog.to_char(conflicting_course.end_time, 'FMHH12:MI AM')
      using errcode = 'exclusion_violation';
  end if;

  return new;
end;
$$;

reset lock_timeout;
reset statement_timeout;
