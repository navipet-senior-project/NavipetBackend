-- Run after applying migrations on a disposable database. Fixture writes are rolled back.
begin;
set local plpgsql.check_asserts = on;

insert into auth.users(id) values
  ('71d892d2-3fb4-44a1-8e02-000000000011'),
  ('71d892d2-3fb4-44a1-8e02-000000000012');

alter table public.classes disable trigger classes_check_time_rules_insert;
insert into public.classes (user_id, course_code, course_name, building, is_online, weekdays, start_time, end_time)
values ('71d892d2-3fb4-44a1-8e02-000000000011', 'LEGACY', 'Legacy', '', true, '{6,6}', '05:00', '06:00');
alter table public.classes enable trigger classes_check_time_rules_insert;

insert into public.classes (user_id, course_code, course_name, building, is_online, weekdays, start_time, end_time)
values ('71d892d2-3fb4-44a1-8e02-000000000012', 'OTHER', 'Other owner', '', true, '{1}', '06:00', '06:50');

-- A privileged writer can see both owners' rows. Overlap must still be owner-scoped.
insert into public.classes (user_id, course_code, course_name, building, is_online, weekdays, start_time, end_time)
values ('71d892d2-3fb4-44a1-8e02-000000000011', 'MIN', 'Minimum duration', '', true, '{2,1}', '06:00', '06:50');

select set_config('request.jwt.claim.sub', '71d892d2-3fb4-44a1-8e02-000000000011', true);
set local role authenticated;

do $$
declare
  owner_id uuid := auth.uid();
  candidate record;
begin
  insert into public.classes (user_id, course_code, course_name, building, is_online, weekdays, start_time, end_time)
  values
    (owner_id, 'SUN', 'Sunday 25 minutes', '', true, '{7}', '06:00', '06:25'),
    (owner_id, 'MAX', 'Maximum duration', '', true, '{1}', '06:50', '16:50'),
    (owner_id, 'LAST', 'Latest end', '', true, '{1}', '23:09:59', '23:59:59'),
    (owner_id, 'EDIT', 'Schedule edit', '', true, '{}', '06:00', '07:00');

  for candidate in
    select * from (values
      (time '05:59:59.999999', time '07:00', '{}'::smallint[],
        'Class start time must be 6:00 AM or later.'),
      (time '06:00', time '06:00', '{}',
        'End time must be later than start time.'),
      (time '06:00', time '05:59:59.999999', '{}',
        'End time must be later than start time.'),
      (time '06:00', time '06:24:59.999999', '{1}',
        'A class must be at least 25 minutes long.'),
      (time '06:00', time '16:00:00.000001', '{}',
        'A class cannot be longer than 10 hours.'),
      (time '23:09:59', time '23:59:59.000001', '{}',
        'Class end time must be 11:59:59 PM or earlier.'),
      (time '23:00', time '24:00', '{}',
        'Class end time must be 11:59:59 PM or earlier.'),
      (time '06:00', time '07:00', '{3,4,3}',
        'Each meeting day can only be listed once.')
    ) as cases(start_time, end_time, weekdays, message)
  loop
    begin
      insert into public.classes (user_id, course_code, course_name, building, is_online, weekdays, start_time, end_time)
      values (owner_id, 'INVALID', 'Invalid class', '', true, candidate.weekdays, candidate.start_time, candidate.end_time);
      raise exception 'insert accepted invalid schedule: %', candidate.message;
    exception when check_violation then
      assert sqlerrm = candidate.message, 'unexpected insert error: ' || sqlerrm;
    end;

    begin
      update public.classes
      set start_time = candidate.start_time, end_time = candidate.end_time, weekdays = candidate.weekdays
      where course_code = 'EDIT';
      raise exception 'update accepted invalid schedule: %', candidate.message;
    exception when check_violation then
      assert sqlerrm = candidate.message, 'unexpected update error: ' || sqlerrm;
    end;
  end loop;

  update public.classes
  set course_name = 'Renamed', start_time = time '05:00', end_time = time '06:00', weekdays = '{6,6}'
  where course_code = 'LEGACY';
  assert found, 'legacy row must remain renameable with unchanged schedule fields';

  update public.classes
  set start_time = time '06:00', end_time = time '06:50', weekdays = '{6}'
  where course_code = 'LEGACY';
  assert found, 'legacy schedule can be corrected';

  begin
    insert into public.classes (user_id, course_code, course_name, building, is_online, weekdays, start_time, end_time)
    values (owner_id, 'OVERLAP', 'Overlapping class', '', true, '{1}', '06:00', '06:50');
    raise exception 'accepted overlapping class';
  exception when exclusion_violation then
    assert sqlerrm = 'Class time overlaps with MIN (6:00 AM–6:50 AM).',
      'unexpected overlap error: ' || sqlerrm;
  end;

  raise notice 'class time rules checks passed';
end $$;

rollback;
