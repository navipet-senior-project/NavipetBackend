set lock_timeout = '5s';
set statement_timeout = '60s';

do $$
begin
  -- The original migration is recorded even on a database missing this table.
  if to_regclass('public.pet_costumes') is not null then
    return;
  end if;

  create table public.pet_costumes (
    id text primary key check (length(id) > 0),
    name text not null,
    price integer not null check (price > 0),
    asset_reference text not null
  );
  alter table public.pet_costumes enable row level security;
  revoke all on public.pet_costumes from public, anon, authenticated;
  grant select on public.pet_costumes to authenticated;
  create policy "Costumes are readable by authenticated users" on public.pet_costumes
    for select to authenticated using (true);

  -- The pack rarity migration retired beach_hat. Keep its ownership records.
  insert into public.pet_costumes (id, name, price, asset_reference) values
    ('csulb_tee', 'CSULB Tee', 20, 'csulb_tee'),
    ('grad_cap', 'Grad Cap', 30, 'grad_cap'),
    ('shades', 'Shades', 15, 'shades');
end;
$$;

reset lock_timeout;
reset statement_timeout;
