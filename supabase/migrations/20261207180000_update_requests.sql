-- Updating PacedMind on another of the account's computers (src/server/updates.ts).
--
-- A computer whose PacedMind was built from a checkout on it (npm run desktop) can update itself: it pulls that
-- checkout's branch (git pull --ff-only), then builds and installs again outside the app (scripts/desktop-continue.mjs).
-- Another computer of the account, or the web app, asks it to (update_requests), the way it asks for a session: from a
-- live two-factor session with computer access (never an agent's sign-in), with a two-factor code from the last five
-- minutes unless the computer asked takes requests without one. A request names only the computer: the checkout, its
-- branch and the commands are that computer's own record of its build, never the row's. The computer asked decides by
-- its own setting for requests from elsewhere (refuse, ask you, or do it), says when it starts, and once the app is back
-- says how it went (the commit it built and a short note). Ten minutes to answer, one open request per computer, at
-- most ten waiting in the account; answered once and finished once, only by the computer asked, or withdrawn while it
-- waits.

create table public.update_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  -- The computer asked.
  device_id uuid not null,
  -- The computer asking, set by the trigger: the caller's own, or null from the web app.
  from_device_id uuid,
  -- Whether it came with a two-factor code from the last five minutes, as the database found: set by the trigger.
  fresh_code boolean not null default false,
  requested_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes',
  status text not null default 'pending'
    check (status in ('pending', 'updating', 'done', 'failed', 'refused', 'expired', 'withdrawn')),
  -- The commit the computer builds or built (its checkout's HEAD after pulling).
  build_commit text check (build_commit ~ '^[0-9a-f]{7,40}$'),
  -- What the computer says about it: what it pulled, why it refused or failed. No paths.
  note text check (char_length(note) <= 500),
  decided_at timestamptz,
  finished_at timestamptz,
  unique (user_id, id),
  foreign key (user_id, device_id) references public.devices(user_id, id) on delete cascade,
  foreign key (user_id, from_device_id) references public.devices(user_id, id) on delete cascade,
  check (from_device_id is null or device_id <> from_device_id)
);
create index update_requests_device on public.update_requests(user_id, device_id, requested_at desc);

create function private.update_request_defaults() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_from uuid;
begin
  -- Before anything else (the policies check after this trigger): a person's session with computer access only.
  if not private.computer_session_ok() then
    raise exception 'Asking a computer to update takes a two-factor session.' using errcode = '42501';
  end if;
  select d.id into v_from from public.devices d
    where d.user_id = auth.uid() and d.revoked_at is null
      and d.auth_session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid;
  -- Serialize requests to one computer.
  perform 1 from public.devices d where d.id = new.device_id and d.user_id = new.user_id and d.revoked_at is null for update;
  if not found then raise exception 'That computer is signed out of PacedMind.' using errcode = '42501'; end if;
  if v_from = new.device_id then
    raise exception 'A computer updates itself from its own window, not through the account.' using errcode = '42501';
  end if;
  delete from public.update_requests where user_id = new.user_id and requested_at < now() - interval '30 days';
  if exists (select 1 from public.update_requests r
      where r.user_id = new.user_id and r.device_id = new.device_id
        and ((r.status = 'pending' and r.expires_at > now())
             or (r.status = 'updating' and r.decided_at > now() - interval '1 hour'))) then
    raise exception 'That computer already has an update waiting or running.' using errcode = '54000';
  end if;
  if (select count(*) from public.update_requests r
      where r.user_id = new.user_id and r.status = 'pending' and r.expires_at > now()) >= 10 then
    raise exception 'Too many update requests are waiting. Wait for them to be answered or expire.' using errcode = '54000';
  end if;
  new.from_device_id := v_from;
  new.fresh_code := private.recent_mfa(300);
  new.requested_at := now();
  new.expires_at := now() + interval '10 minutes';
  new.status := 'pending';
  new.build_commit := null;
  new.note := null;
  new.decided_at := null;
  new.finished_at := null;
  return new;
end $$;

-- The computer asked starts it, refuses it or lets it expire, then says once how it went. Anyone else of the account
-- (with computer access) can only withdraw it while it waits.
create function private.update_request_answered() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_own_computer(old.device_id) then
    if old.status = 'pending' and new.status in ('updating', 'refused', 'expired') then
      if new.status = 'updating' and old.expires_at <= now() then
        raise exception 'That update request has expired.' using errcode = '42501';
      end if;
      new.decided_at := now();
    elsif old.status = 'updating' and new.status in ('done', 'failed') then
      new.finished_at := now();
    else
      raise exception 'An update request is started, refused or left to expire once, then finished once.' using errcode = '42501';
    end if;
  elsif old.status = 'pending' and new.status = 'withdrawn' then
    new.build_commit := null;
    new.note := null;
    new.decided_at := now();
  else
    raise exception 'Only the computer asked answers an update request; it can be withdrawn while it waits.' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger update_request_defaults before insert on public.update_requests
  for each row execute function private.update_request_defaults();
create trigger update_request_answered before update on public.update_requests
  for each row execute function private.update_request_answered();
-- The computer asked reads its requests within seconds, and open pages show what became of them.
create trigger update_requests_bump after insert or update on public.update_requests
  for each row execute function private.bump_version();
-- Asking starts something new, so it needs Cloud (once billing is on); the computer asked still settles what waits.
create trigger update_requests_require_cloud before insert on public.update_requests
  for each statement execute function private.require_cloud();

revoke all on public.update_requests from anon, authenticated;
grant select on public.update_requests to authenticated;
grant insert (device_id) on public.update_requests to authenticated;
grant update (status, build_commit, note) on public.update_requests to authenticated;
alter table public.update_requests enable row level security;
create policy "Own update requests" on public.update_requests for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
-- A person's two-factor session with computer access (a computer's, or the web app's), never an agent's sign-in.
create policy "Two-factor session with computer access" on public.update_requests as restrictive for select to authenticated
  using ((select private.computer_session_ok()));
create policy "A fresh code, or where none is needed" on public.update_requests as restrictive for insert to authenticated
  with check ((select private.computer_session_ok())
    and ((select private.recent_mfa(300)) or private.takes_requests_without_code(device_id)));
create policy "Two-factor session updates" on public.update_requests as restrictive for update to authenticated
  using ((select private.computer_session_ok())) with check ((select private.computer_session_ok()));
