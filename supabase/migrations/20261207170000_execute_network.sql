-- Your computers' network for Execute (src/server/execute/pairing.ts).
--
-- Pairing through the account connects one computer to another's Execute, one way. The network makes one pairing
-- enough: once a computer sends its pairing for a request that came with a two-factor code, or that you allowed on it,
-- both computers are in the account's network. Its computers then ask each other for their Execute without a code and
-- answer each other without asking you, so each reaches every other. Signing in alone never joins it, nor does a
-- pairing a computer sent by itself to a request without a code. Each computer takes part while its own switch says so
-- (`active`, which only that computer changes), and one signed out of PacedMind is out with it.

create table public.execute_network (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  device_id uuid not null,
  -- That computer's own switch: whether it takes part.
  active boolean not null default true,
  joined_at timestamptz not null default now(),
  -- The pairing that brought it in (gone once that request is cleaned up).
  via_request uuid,
  primary key (user_id, device_id),
  foreign key (user_id, device_id) references public.devices(user_id, id) on delete cascade
);

-- The computer this sign-in is, or null (the web app, an agent).
create function private.calling_computer() returns uuid
language sql stable security definer set search_path = '' as $$
  select d.id from public.devices d
  where d.user_id = auth.uid() and d.revoked_at is null
    and d.auth_session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid
  limit 1
$$;

-- Whether two computers of this account are both in its network, signed in and taking part.
create function private.in_network(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select a is not null and b is not null and a <> b and (
    select count(*) from public.execute_network n
      join public.devices d on d.user_id = n.user_id and d.id = n.device_id
    where n.user_id = auth.uid() and n.device_id in (a, b) and n.active and d.revoked_at is null
  ) = 2
$$;

revoke all on public.execute_network from anon, authenticated;
grant select on public.execute_network to authenticated;
grant update (active) on public.execute_network to authenticated;
alter table public.execute_network enable row level security;
create policy "Own network" on public.execute_network for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
-- Read from a two-factor session (never an agent's sign-in): which computers are in it, nothing else.
create policy "Two-factor session" on public.execute_network as restrictive for select to authenticated
  using ((select private.computer_session_ok()));
-- Only the computer itself steps out or back in.
create policy "That computer alone" on public.execute_network as restrictive for update to authenticated
  using ((select private.computer_session_ok()) and private.is_own_computer(device_id))
  with check ((select private.computer_session_ok()) and private.is_own_computer(device_id));

/* ---------- requests between the network's computers ---------- */

-- Whether both computers were in the network when it was asked: the computer asked then sends it without asking you.
alter table public.execute_pair_requests add column network boolean not null default false;
-- The computer asked says you allowed it there (only when it sends the pairing).
alter table public.execute_pair_requests add column approved boolean not null default false;
grant update (approved) on public.execute_pair_requests to authenticated;

create or replace function private.execute_pair_defaults() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_from uuid;
begin
  select d.id into v_from from public.devices d
    where d.user_id = auth.uid() and d.revoked_at is null
      and d.auth_session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid;
  if v_from is null then
    raise exception 'Only a computer signed in to PacedMind asks another for its Execute.' using errcode = '42501';
  end if;
  -- Serialize requests to one computer.
  perform 1 from public.devices d where d.id = new.device_id and d.user_id = new.user_id and d.revoked_at is null for update;
  if not found then raise exception 'That computer is signed out of PacedMind.' using errcode = '42501'; end if;
  if not exists (select 1 from public.devices d where d.id = new.device_id and d.execute_share is not null) then
    raise exception 'That computer doesn''t share its Execute. Turn on Execute on your other computers there.' using errcode = '42501';
  end if;
  delete from public.execute_pair_requests where user_id = new.user_id and expires_at < now() - interval '1 day';
  if (select count(*) from public.execute_pair_requests r
      where r.user_id = new.user_id and r.status = 'pending' and r.expires_at > now()) >= 10 then
    raise exception 'Too many requests for Execute are waiting. Wait for them to be answered or expire.' using errcode = '54000';
  end if;
  new.from_device_id := v_from;
  new.fresh_code := private.recent_mfa(300);
  new.network := private.in_network(v_from, new.device_id);
  new.approved := false;
  new.requested_at := now();
  new.expires_at := now() + interval '10 minutes';
  new.status := 'pending';
  new.sealed := null;
  new.note := null;
  new.decided_at := null;
  return new;
end $$;

-- As before, and `approved` only from the computer asked, as it sends the pairing.
create or replace function private.execute_pair_answered() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status <> 'pending' then
    raise exception 'A request for Execute is answered once.' using errcode = '42501';
  end if;
  if private.is_own_computer(old.device_id) then
    if new.status not in ('sent', 'refused', 'expired') then
      raise exception 'The computer asked sends the pairing, refuses or lets the request expire.' using errcode = '42501';
    end if;
    if new.status = 'sent' and old.expires_at <= now() then
      raise exception 'That request for Execute has expired.' using errcode = '42501';
    end if;
  elsif private.is_own_computer(old.from_device_id) then
    if new.status <> 'withdrawn' or new.sealed is not null or new.approved then
      raise exception 'The computer asking can only withdraw its request.' using errcode = '42501';
    end if;
  else
    raise exception 'Only the computers it''s between answer a request for Execute.' using errcode = '42501';
  end if;
  if new.status <> 'sent' then
    new.sealed := null;
    new.approved := false;
  end if;
  new.decided_at := now();
  return new;
end $$;

-- A pairing sent for a request with a fresh code, or one you allowed on the computer asked, brings both computers into
-- the network (a computer that stepped out stays out until it steps back in itself).
create function private.execute_network_join() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'sent' and old.status = 'pending' and not new.network and (new.fresh_code or new.approved)
     and not exists (select 1 from public.devices d where d.user_id = new.user_id
                     and d.id in (new.device_id, new.from_device_id) and d.revoked_at is not null) then
    insert into public.execute_network(user_id, device_id, via_request)
      values (new.user_id, new.device_id, new.id), (new.user_id, new.from_device_id, new.id)
      on conflict (user_id, device_id) do nothing;
  end if;
  return null;
end $$;
create trigger execute_network_join after update on public.execute_pair_requests
  for each row execute function private.execute_network_join();

-- Requests between the network's computers need no code.
drop policy "A computer's two-factor session, with a fresh code or where none is needed" on public.execute_pair_requests;
create policy "A computer's two-factor session, with a fresh code, where none is needed or within the network"
  on public.execute_pair_requests as restrictive for insert to authenticated
  with check ((select private.computer_session_ok())
    and ((select private.recent_mfa(300)) or private.takes_requests_without_code(device_id)
         or private.in_network((select private.calling_computer()), device_id)));

-- The pairings made so far, which you asked for from one computer and the other sent: their computers start out in it.
insert into public.execute_network(user_id, device_id, via_request)
select distinct on (r.user_id, x.device_id) r.user_id, x.device_id, r.id
from public.execute_pair_requests r
  cross join lateral (values (r.device_id), (r.from_device_id)) as x(device_id)
  join public.devices d on d.user_id = r.user_id and d.id = x.device_id and d.revoked_at is null
where r.status = 'sent'
order by r.user_id, x.device_id, r.decided_at
on conflict (user_id, device_id) do nothing;

revoke execute on function private.calling_computer() from public, anon;
revoke execute on function private.in_network(uuid, uuid) from public, anon;
grant execute on function private.calling_computer() to authenticated;
grant execute on function private.in_network(uuid, uuid) to authenticated;
