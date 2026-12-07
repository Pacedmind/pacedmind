-- Which area each computer's Execute threads belong to, for the account's other computers (src/server/execute/plan.ts).
--
-- A computer puts its own threads under areas by its links and by its folders, which only it knows. Another computer
-- paired with its Execute sees those threads too, and until now put them in groups of their own. Now each computer says
-- in its entry, for each of its T3 projects (by its engine's ids), the area and the plan project it belongs to:
-- {"environment": "<T3 environment id>", "links": [{"project": "<T3 project id>", "area": "<uuid>", "planProject": "<uuid>"|null}]}.
-- Ids only, never a folder or a title, at most 500, and only that computer's own sign-in changes it.
--
-- Also: execute_share_ok let a share through whose keys were others (a missing key made a test null, not false).

create or replace function private.execute_share_ok(share jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  a jsonb;
  ip text;
  o int[];
begin
  if jsonb_typeof(share) is distinct from 'object' then return false; end if;
  if (select count(*) from jsonb_object_keys(share)) <> 2 then return false; end if;
  if jsonb_typeof(share -> 'port') is distinct from 'number' then return false; end if;
  if (share ->> 'port') !~ '^[0-9]{4,5}$' then return false; end if;
  if (share ->> 'port')::int not between 1024 and 65535 then return false; end if;
  if jsonb_typeof(share -> 'addresses') is distinct from 'array' then return false; end if;
  if jsonb_array_length(share -> 'addresses') not between 1 and 8 then return false; end if;
  for a in select value from jsonb_array_elements(share -> 'addresses') loop
    if jsonb_typeof(a) is distinct from 'string' then return false; end if;
    ip := a #>> '{}';
    if ip !~ '^[0-9]{1,3}(\.[0-9]{1,3}){3}$' then return false; end if;
    o := string_to_array(ip, '.')::int[];
    if o[1] > 255 or o[2] > 255 or o[3] > 255 or o[4] > 255 then return false; end if;
    if not (o[1] = 10 or (o[1] = 172 and o[2] between 16 and 31) or (o[1] = 192 and o[2] = 168)
            or (o[1] = 100 and o[2] between 64 and 127)) then
      return false;
    end if;
  end loop;
  return true;
end $$;

create function private.execute_links_ok(v jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  l jsonb;
  id text := '^[A-Za-z0-9_.:-]{1,128}$';
  uuid text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if jsonb_typeof(v) is distinct from 'object' then return false; end if;
  if (select count(*) from jsonb_object_keys(v)) <> 2 then return false; end if;
  if jsonb_typeof(v -> 'environment') is distinct from 'string' or (v ->> 'environment') !~ id then return false; end if;
  if jsonb_typeof(v -> 'links') is distinct from 'array' then return false; end if;
  if jsonb_array_length(v -> 'links') > 500 then return false; end if;
  for l in select value from jsonb_array_elements(v -> 'links') loop
    if jsonb_typeof(l) is distinct from 'object' then return false; end if;
    if (select count(*) from jsonb_object_keys(l)) <> 3 then return false; end if;
    if jsonb_typeof(l -> 'project') is distinct from 'string' or (l ->> 'project') !~ id then return false; end if;
    if jsonb_typeof(l -> 'area') is distinct from 'string' or (l ->> 'area') !~ uuid then return false; end if;
    if jsonb_typeof(l -> 'planProject') is distinct from 'null'
       and (jsonb_typeof(l -> 'planProject') is distinct from 'string' or (l ->> 'planProject') !~ uuid) then
      return false;
    end if;
  end loop;
  return true;
end $$;

alter table public.devices add column execute_links jsonb
  check (execute_links is null or (octet_length(execute_links::text) <= 98304 and private.execute_links_ok(execute_links)));
grant update (execute_links) on public.devices to authenticated;

-- The same trigger as execute_share's: only that computer says which areas its threads are under.
create or replace function private.device_execute_share() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated'
    and (new.execute_share is distinct from old.execute_share or new.execute_links is distinct from old.execute_links)
    and not private.is_own_computer(old.id) then
    raise exception 'Only that computer says where it shares its Execute and which areas its threads are under.' using errcode = '42501';
  end if;
  return new;
end $$;

revoke execute on function private.execute_links_ok(jsonb) from public, anon;
grant execute on function private.execute_links_ok(jsonb) to authenticated;
