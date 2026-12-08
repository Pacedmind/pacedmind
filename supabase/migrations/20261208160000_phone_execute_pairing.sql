-- Your phone asks a computer for its Execute (src/server/execute/phone.ts, mobile/computers.jsx).
--
-- Until now only a computer asked another for its Execute (20261207150000_execute_pairing.sql). The phone app has no
-- computer entry: it is signed in to the hosted app, and its own code makes the key the answer is sealed to and keeps
-- it, so neither the hosted app nor the database can open the answer. A request may now also come from a person's
-- two-factor session with computer access that isn't a computer's (never an agent's sign-in): its from_device_id is
-- null, from_session is that sign-in (set by the trigger), and from_name what the app calls itself (its phone's model),
-- for the computer asked to show you. Only that sign-in reads its requests and withdraws them, and a phone is never in
-- your computers' network. The rest is as for a computer: a fresh code unless the computer asked takes requests
-- without one, decided by that computer's own setting for requests from elsewhere, answered once.

alter table public.execute_pair_requests alter column from_device_id drop not null;
alter table public.execute_pair_requests add column from_session uuid;
alter table public.execute_pair_requests add column from_name text
  check (from_name is null or (char_length(from_name) between 1 and 60 and from_name !~ '[[:cntrl:]]'));
-- A computer's request names the computer; any other names the sign-in and what it calls itself.
alter table public.execute_pair_requests add constraint execute_pair_requests_asker
  check ((from_device_id is null) = (from_session is not null) and (from_device_id is null) = (from_name is not null));
create index execute_pair_requests_session on public.execute_pair_requests(user_id, from_session) where from_session is not null;
grant insert (from_name) on public.execute_pair_requests to authenticated;

create or replace function private.execute_pair_defaults() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_session uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  v_from uuid;
begin
  select d.id into v_from from public.devices d
    where d.user_id = auth.uid() and d.revoked_at is null and d.auth_session_id = v_session;
  -- Not a computer: a person's own two-factor session with computer access (the phone app), never an agent's sign-in.
  if v_from is null and (v_session is null or not private.computer_session_ok()) then
    raise exception 'Only your computers and the PacedMind app on your phone ask a computer for its Execute.' using errcode = '42501';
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
  new.from_session := case when v_from is null then v_session end;
  new.from_name := case when v_from is null then coalesce(nullif(btrim(left(new.from_name, 60)), ''), 'Phone') end;
  new.fresh_code := private.recent_mfa(300);
  new.network := v_from is not null and private.in_network(v_from, new.device_id);
  new.approved := false;
  new.requested_at := now();
  new.expires_at := now() + interval '10 minutes';
  new.status := 'pending';
  new.sealed := null;
  new.note := null;
  new.decided_at := null;
  return new;
end $$;

-- As before, and the sign-in that asked from the phone can only withdraw its own request.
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
  elsif private.is_own_computer(old.from_device_id)
     or (old.from_session is not null and old.from_session = nullif(auth.jwt() ->> 'session_id', '')::uuid) then
    if new.status <> 'withdrawn' or new.sealed is not null or new.approved then
      raise exception 'The one asking can only withdraw its request.' using errcode = '42501';
    end if;
  else
    raise exception 'Only the computer asked and the one asking answer a request for Execute.' using errcode = '42501';
  end if;
  if new.status <> 'sent' then
    new.sealed := null;
    new.approved := false;
  end if;
  new.decided_at := now();
  return new;
end $$;

-- The network is your computers': a pairing sent to the phone brings no one into it.
create or replace function private.execute_network_join() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'sent' and old.status = 'pending' and new.from_device_id is not null and not new.network
     and (new.fresh_code or new.approved)
     and not exists (select 1 from public.devices d where d.user_id = new.user_id
                     and d.id in (new.device_id, new.from_device_id) and d.revoked_at is not null) then
    insert into public.execute_network(user_id, device_id, via_request)
      values (new.user_id, new.device_id, new.id), (new.user_id, new.from_device_id, new.id)
      on conflict (user_id, device_id) do nothing;
  end if;
  return null;
end $$;

-- The two computers see a request between them, and the sign-in that asked from the phone sees its own.
drop policy "Between the two computers" on public.execute_pair_requests;
create policy "Between the computer asked and the one asking" on public.execute_pair_requests as restrictive for select
  to authenticated
  using ((select private.computer_session_ok())
    and (private.is_own_computer(device_id) or private.is_own_computer(from_device_id)
         or from_session = (select nullif(auth.jwt() ->> 'session_id', '')::uuid)));
drop policy "Answered by the two computers" on public.execute_pair_requests;
create policy "Answered by the computer asked or the one asking" on public.execute_pair_requests as restrictive for update
  to authenticated
  using ((select private.computer_session_ok())
    and (private.is_own_computer(device_id) or private.is_own_computer(from_device_id)
         or from_session = (select nullif(auth.jwt() ->> 'session_id', '')::uuid)))
  with check ((select private.computer_session_ok())
    and (private.is_own_computer(device_id) or private.is_own_computer(from_device_id)
         or from_session = (select nullif(auth.jwt() ->> 'session_id', '')::uuid)));
