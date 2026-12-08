-- An area's computer: where Execute starts the area's threads by default, in the area's folder there. One for the
-- account, chosen in Execute's new-thread menu; the folder itself stays that computer's own setting (device.ts), never
-- a row's. Computers are personal, so a team workspace's area names none.
alter table public.areas
  add column device_id uuid,
  add foreign key (user_id, device_id) references public.devices (user_id, id) on delete set null (device_id);
create index areas_device_idx on public.areas (user_id, device_id);

create function private.area_device_personal() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.workspace_id is not null then
    new.device_id := null;
  end if;
  return new;
end $$;
revoke execute on function private.area_device_personal() from public, anon, authenticated;

create trigger areas_device_personal before insert or update of device_id, workspace_id on public.areas
  for each row execute function private.area_device_personal();

-- Which of a computer's T3 projects are its folders for an area and the area's projects (`homes`), next to the links
-- of its threads: the other computers start a thread in the area's folder there by it. Ids only, as the links.
create or replace function private.execute_links_ok(v jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  l jsonb;
  list text;
  id text := '^[A-Za-z0-9_.:-]{1,128}$';
  uuid text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  n integer;
begin
  if jsonb_typeof(v) is distinct from 'object' then return false; end if;
  select count(*) into n from jsonb_object_keys(v);
  if not (n = 2 or (n = 3 and v ? 'homes')) then return false; end if;
  if jsonb_typeof(v -> 'environment') is distinct from 'string' or (v ->> 'environment') !~ id then return false; end if;
  foreach list in array array['links', 'homes'] loop
    if list = 'homes' and not v ? 'homes' then continue; end if;
    if jsonb_typeof(v -> list) is distinct from 'array' then return false; end if;
    if jsonb_array_length(v -> list) > 500 then return false; end if;
    for l in select value from jsonb_array_elements(v -> list) loop
      if jsonb_typeof(l) is distinct from 'object' then return false; end if;
      if (select count(*) from jsonb_object_keys(l)) <> 3 then return false; end if;
      if jsonb_typeof(l -> 'project') is distinct from 'string' or (l ->> 'project') !~ id then return false; end if;
      if jsonb_typeof(l -> 'area') is distinct from 'string' or (l ->> 'area') !~ uuid then return false; end if;
      if jsonb_typeof(l -> 'planProject') is distinct from 'null'
         and (jsonb_typeof(l -> 'planProject') is distinct from 'string' or (l ->> 'planProject') !~ uuid) then
        return false;
      end if;
    end loop;
  end loop;
  return true;
end $$;
