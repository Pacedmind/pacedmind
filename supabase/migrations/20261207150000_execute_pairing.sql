-- Execute on your other computers, through the account (src/server/execute/pairing.ts).
--
-- Until now a computer reached another's Execute only with a one-time code read off that computer's Settings. Now a
-- computer that shares its Execute says where in its entry (execute_share: its private addresses and the port, nothing
-- else, and only its own sign-in changes it), and another computer of the account asks it to pair
-- (execute_pair_requests), the way it asks it to start a session: from a computer's live two-factor session (never an
-- agent's sign-in, never the web app), with a two-factor code from the last five minutes unless the computer asked takes
-- requests without one. The computer asked decides by its own setting for requests from elsewhere (refuse, ask you,
-- or start), and answers with T3's one-time code sealed to a key the asking computer made for this request and keeps to
-- itself, so the answer in the row is of no use to anyone else who can read it. Ten minutes to expire, at most ten
-- waiting, answered once, only by the computer asked (or withdrawn by the one asking).

/* ---------- where a computer shares its Execute ---------- */

-- {"port": 1024..65535, "addresses": ["100.x.y.z", ...]}: one to eight private IPv4 addresses (RFC 1918, or a tailnet's
-- 100.64.0.0/10), never loopback or a public one, and nothing else.
create function private.execute_share_ok(share jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  a jsonb;
  ip text;
  o int[];
begin
  if jsonb_typeof(share) <> 'object' or (select count(*) from jsonb_object_keys(share)) <> 2 then return false; end if;
  if jsonb_typeof(share -> 'port') <> 'number' or (share ->> 'port') !~ '^[0-9]{4,5}$'
     or (share ->> 'port')::int not between 1024 and 65535 then
    return false;
  end if;
  if jsonb_typeof(share -> 'addresses') <> 'array' or jsonb_array_length(share -> 'addresses') not between 1 and 8 then
    return false;
  end if;
  for a in select value from jsonb_array_elements(share -> 'addresses') loop
    if jsonb_typeof(a) <> 'string' then return false; end if;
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

alter table public.devices add column execute_share jsonb
  check (execute_share is null or private.execute_share_ok(execute_share));
grant update (execute_share) on public.devices to authenticated;

-- A trigger of its own, as for note_displays: only that computer says where it shares its Execute.
create function private.device_execute_share() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated' and new.execute_share is distinct from old.execute_share
    and not private.is_own_computer(old.id) then
    raise exception 'Only that computer says where it shares its Execute.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger device_execute_share before update on public.devices
  for each row execute function private.device_execute_share();

/* ---------- asking a computer to pair ---------- */

create table public.execute_pair_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  -- The computer asked.
  device_id uuid not null,
  -- The computer asking: the caller's own, set by the trigger.
  from_device_id uuid not null,
  -- The asking computer's X25519 public key for this request (base64url, 32 bytes): the answer is sealed to it.
  public_key text not null check (public_key ~ '^[A-Za-z0-9_-]{43}$'),
  -- Whether it came with a two-factor code from the last five minutes, as the database found: set by the trigger.
  fresh_code boolean not null default false,
  requested_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes',
  status text not null default 'pending' check (status in ('pending', 'sent', 'refused', 'expired', 'withdrawn')),
  -- T3's pairing (its one-time code and where to use it), sealed to public_key: only the asking computer opens it.
  sealed text check (sealed is null or (sealed ~ '^[A-Za-z0-9_-]+$' and char_length(sealed) between 80 and 4000)),
  note text check (char_length(note) <= 500),
  decided_at timestamptz,
  unique (user_id, id),
  foreign key (user_id, device_id) references public.devices(user_id, id) on delete cascade,
  foreign key (user_id, from_device_id) references public.devices(user_id, id) on delete cascade,
  check (device_id <> from_device_id),
  check ((status = 'sent') = (sealed is not null))
);
create index execute_pair_requests_device on public.execute_pair_requests(user_id, device_id, status);
create index execute_pair_requests_from on public.execute_pair_requests(user_id, from_device_id, requested_at desc);

create function private.execute_pair_defaults() returns trigger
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
  new.requested_at := now();
  new.expires_at := now() + interval '10 minutes';
  new.status := 'pending';
  new.sealed := null;
  new.note := null;
  new.decided_at := null;
  return new;
end $$;

-- Answered once: the computer asked sends the sealed pairing, refuses or lets it expire; the computer asking can only
-- withdraw it.
create function private.execute_pair_answered() returns trigger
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
    if new.status <> 'withdrawn' or new.sealed is not null then
      raise exception 'The computer asking can only withdraw its request.' using errcode = '42501';
    end if;
  else
    raise exception 'Only the computers it''s between answer a request for Execute.' using errcode = '42501';
  end if;
  if new.status <> 'sent' then new.sealed := null; end if;
  new.decided_at := now();
  return new;
end $$;

create trigger execute_pair_defaults before insert on public.execute_pair_requests
  for each row execute function private.execute_pair_defaults();
create trigger execute_pair_answered before update on public.execute_pair_requests
  for each row execute function private.execute_pair_answered();
-- The computer asked reads its requests within seconds, as for a session asked of it.
create trigger execute_pair_requests_bump after insert or update on public.execute_pair_requests
  for each row execute function private.bump_version();

revoke all on public.execute_pair_requests from anon, authenticated;
grant select on public.execute_pair_requests to authenticated;
grant insert (device_id, public_key) on public.execute_pair_requests to authenticated;
grant update (status, sealed, note) on public.execute_pair_requests to authenticated;
alter table public.execute_pair_requests enable row level security;
create policy "Own Execute requests" on public.execute_pair_requests for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
-- A computer's two-factor session, never an agent's sign-in or the web app's: only the two computers involved see it.
create policy "Between the two computers" on public.execute_pair_requests as restrictive for select to authenticated
  using ((select private.computer_session_ok())
    and (private.is_own_computer(device_id) or private.is_own_computer(from_device_id)));
create policy "A computer's two-factor session, with a fresh code or where none is needed" on public.execute_pair_requests
  as restrictive for insert to authenticated
  with check ((select private.computer_session_ok())
    and ((select private.recent_mfa(300)) or private.takes_requests_without_code(device_id)));
create policy "Answered by the two computers" on public.execute_pair_requests as restrictive for update to authenticated
  using ((select private.computer_session_ok())
    and (private.is_own_computer(device_id) or private.is_own_computer(from_device_id)))
  with check ((select private.computer_session_ok())
    and (private.is_own_computer(device_id) or private.is_own_computer(from_device_id)));

revoke execute on function private.execute_share_ok(jsonb) from public, anon;
grant execute on function private.execute_share_ok(jsonb) to authenticated;
