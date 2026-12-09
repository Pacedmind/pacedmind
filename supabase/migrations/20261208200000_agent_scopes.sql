-- What each agent connected to PacedMind Cloud may do, and how long it stays connected without being used.
--
-- An agent's OAuth sign-in lasts as long as it's used: Supabase refreshes its token, and only Disconnect, signing out
-- everywhere, deleting the account or the project's session limits (SECURITY.md) end it. So each approval
-- (agent_logins) now also says:
--
-- 1. access: what the connection may do, chosen on the consent page when you allow it and changed later in Settings
--    (update_agent_login):
--    - read: reads the plan; a statement trigger refuses every insert, update and delete it sends (SQLSTATE PT403), in
--      the planning tables and in the functions it calls, which RLS alone wouldn't stop;
--    - plan: reads and changes the plan, as every approval could before; never the computers;
--    - computers: also asks computers for sessions, folders and notes, and answers questions where a computer lets
--      agents answer, only for an approval made from an established two-factor session (mfa_approved), as before.
--    device_ids narrows that to the computers you picked (null: all of them). Each sign-in of a computer is an entry
--    of its own, so a computer counts when it has the name and system of an entry you picked: signing in again
--    keeps it in, renaming it takes it out.
-- 2. idle_days: an approval unused for that many days ends (30, 90 or 365; null: never). last_used_at is when the
--    agent last reached PacedMind's MCP server (claim_agent_scope, at most every five minutes). Past the limit, the
--    database stops answering it at once (private.agent_ok), and its next call or the next look at Settings signs
--    it out and removes the approval.
-- 3. The approvals that existed keep what they could do: computers where they were approved with established
--    two-factor sign-in, else plan; all computers; 90 days.

/* ---------- 1. the columns ---------- */

alter table public.agent_logins
  add column access text not null default 'plan' check (access in ('read', 'plan', 'computers')),
  add column device_ids uuid[] check (device_ids is null or (cardinality(device_ids) between 1 and 20 and array_position(device_ids, null) is null)),
  add column idle_days integer default 90 check (idle_days is null or idle_days in (30, 90, 365)),
  add column last_used_at timestamptz;

update public.agent_logins l
  set access = case when l.mfa_approved then 'computers' else 'plan' end,
      last_used_at = coalesce(greatest(l.claimed_at, (select s.updated_at from auth.sessions s where s.id = l.session_id)), l.claimed_at);

-- A list of computers only with computers. (Computers count only for an approval made with established two-factor
-- sign-in, mfa_approved: private.agent_computer_ok checks both, and the functions below give no other.)
alter table public.agent_logins
  add constraint agent_logins_computers_ok check (access = 'computers' or device_ids is null);

-- An approval that doesn't say gets the most it may have, as before: computers with established two-factor sign-in,
-- else the plan. (approve_agent_login always says; this is for anything that inserts one otherwise.)
alter table public.agent_logins alter column access drop default;
create function private.agent_login_defaults() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.access := coalesce(new.access, case when new.mfa_approved then 'computers' else 'plan' end);
  new.last_used_at := coalesce(new.last_used_at, new.claimed_at);
  return new;
end $$;
revoke execute on function private.agent_login_defaults() from public, anon, authenticated;
create trigger agent_logins_defaults before insert on public.agent_logins
  for each row execute function private.agent_login_defaults();

/* ---------- 2. who counts as an approved agent, and what it may do ---------- */

-- As before, and used within its limit.
create or replace function private.agent_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.agent_logins l
    join auth.sessions s on s.id = l.session_id and s.user_id = l.user_id
    where l.session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid
      and l.user_id = auth.uid()
      and s.oauth_client_id = l.client_id
      and l.client_id = nullif(auth.jwt() ->> 'client_id', '')::uuid
      and (s.not_after is null or s.not_after > now())
      and (l.idle_days is null or coalesce(l.last_used_at, l.claimed_at) > now() - make_interval(days => l.idle_days))
  )
$$;

-- Computers: as before, and only for a connection whose access is computers.
create or replace function private.agent_computer_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.agent_ok() and exists (
    select 1 from public.agent_logins l
    where l.session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid
      and l.user_id = auth.uid() and l.mfa_approved and l.access = 'computers'
  ) and exists (
    select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified'
  )
$$;

-- Whether the caller may ask `device`: anyone who isn't an agent signed in with OAuth (the other policies decide for
-- them), or an agent whose connection may use computers and either all of them or one with the name and system of an
-- entry you picked.
create function private.agent_device_ok(device uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select nullif(auth.jwt() ->> 'client_id', '') is null
    or exists (
      select 1 from public.agent_logins l
      where l.session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid
        and l.user_id = auth.uid()
        and l.access = 'computers'
        and (l.device_ids is null or exists (
          select 1
          from public.devices picked
          join public.devices d on d.user_id = picked.user_id
            and lower(btrim(d.name)) = lower(btrim(picked.name)) and d.platform = picked.platform
          where picked.user_id = l.user_id and picked.id = any (l.device_ids) and d.id = device))
    )
$$;

-- Whether the caller may change anything, as far as a connection's access goes: anyone but an agent whose connection
-- is read-only. (An agent without an approval gets nothing anyway: row level security and the functions check
-- private.agent_ok.)
create function private.agent_may_write() returns boolean
language sql stable security definer set search_path = '' as $$
  select nullif(auth.jwt() ->> 'client_id', '') is null
    or not exists (
      select 1 from public.agent_logins l
      where l.session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid
        and l.user_id = auth.uid() and l.access = 'read'
    )
$$;

revoke execute on function private.agent_device_ok(uuid) from public, anon;
grant execute on function private.agent_device_ok(uuid) to authenticated;
revoke execute on function private.agent_may_write() from public, anon, authenticated;

/* ---------- 3. read-only connections ---------- */

-- A trigger rather than a policy, as for billing: an update a policy hides changes nothing and reports no error, and
-- the functions an agent may call (team workspaces, webhooks) write past row level security. Only statements the
-- caller sent, or a function it called, sent: writes nested in other triggers follow a statement already allowed.
create function private.refuse_read_only_agent() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if pg_trigger_depth() = 1 and not private.agent_may_write() then
    raise exception 'This agent can only read your plan. You can let it make changes in PacedMind: Settings → MCP server → Connected agents.'
      using errcode = 'PT403';
  end if;
  return null;
end $$;
revoke execute on function private.refuse_read_only_agent() from public, anon, authenticated;

do $$
declare
  t text;
begin
  foreach t in array array['areas', 'projects', 'tasks', 'subtasks', 'events', 'sessions', 'session_events', 'edges',
                           'settings', 'reports', 'attachments', 'preferences', 'workspaces', 'workspace_members',
                           'workspace_invites', 'workspace_domains', 'member_webhooks', 'launch_requests',
                           'folder_requests', 'task_note_requests', 'session_asks'] loop
    execute format('create trigger %I before insert or update or delete on public.%I '
                   'for each statement execute function private.refuse_read_only_agent()', t || '_read_only_agent', t);
  end loop;
end $$;

/* ---------- 4. the computers a connection may ask ---------- */

do $$
declare
  t text;
begin
  foreach t in array array['launch_requests', 'folder_requests', 'task_note_requests'] loop
    execute format('create policy "The agent''s computers" on public.%I as restrictive for insert to authenticated '
                   'with check (private.agent_device_ok(device_id))', t);
  end loop;
end $$;
-- Questions an agent may see and answer: only those of sessions on its computers.
create policy "The agent's computers" on public.session_asks as restrictive for all to authenticated
  using (private.agent_device_ok(device_id)) with check (private.agent_device_ok(device_id));

/* ---------- 5. allowing, changing and listing connections ---------- */

-- Checks a choice of computers: the account's own entries, at most 20, each once; null for all of them.
create function private.agent_devices(picked uuid[]) returns uuid[]
language plpgsql stable security definer set search_path = '' as $$
declare
  v uuid[];
begin
  if picked is null then
    return null;
  end if;
  select array_agg(distinct d.id) into v from public.devices d where d.user_id = auth.uid() and d.id = any (picked);
  if coalesce(cardinality(v), 0) = 0 or cardinality(v) <> (select count(distinct x) from unnest(picked) x where x is not null) then
    raise exception 'Pick computers of this account.' using errcode = '22023';
  end if;
  if cardinality(v) > 20 then
    raise exception 'Pick at most 20 computers, or all of them.' using errcode = '22023';
  end if;
  return v;
end $$;
revoke execute on function private.agent_devices(uuid[]) from public, anon, authenticated;

-- What a new approval may do: computers needs an established two-factor sign-in (as mfa_approved did), and without a
-- choice it's the most this sign-in may give, as before.
drop function public.approve_agent_login(text);
create function public.approve_agent_login(request_id text, access text default null, computers uuid[] default null,
                                           idle_days integer default 90) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_client uuid;
  v_name text;
  v_redirect text;
  v_expires timestamptz;
  v_id uuid;
  v_mfa boolean := private.computer_session_ok();
  v_access text := coalesce(approve_agent_login.access, case when v_mfa then 'computers' else 'plan' end);
  v_devices uuid[];
begin
  if not private.planner_session_ok() then
    raise exception 'Complete sign-in first.' using errcode = '42501';
  end if;
  if v_access not in ('read', 'plan', 'computers') then
    raise exception 'Choose what the agent may do.' using errcode = '22023';
  end if;
  if v_access = 'computers' and not v_mfa then
    raise exception 'Letting an agent use your computers needs two-factor sign-in: set it up, sign in again, then allow the agent.'
      using errcode = '42501';
  end if;
  if approve_agent_login.idle_days is not null and approve_agent_login.idle_days not in (30, 90, 365) then
    raise exception 'Choose 30, 90 or 365 days, or never.' using errcode = '22023';
  end if;
  v_devices := case when v_access = 'computers' then private.agent_devices(approve_agent_login.computers) end;
  select a.client_id, c.client_name, a.redirect_uri, a.expires_at into v_client, v_name, v_redirect, v_expires
    from auth.oauth_authorizations a
    join auth.oauth_clients c on c.id = a.client_id and c.deleted_at is null
    where a.authorization_id = approve_agent_login.request_id and a.user_id = auth.uid() and a.expires_at > now()
      and a.status::text in ('pending', 'approved');
  if v_client is null then
    raise exception 'That sign-in request has expired. Start connecting the agent again.' using errcode = 'P0002';
  end if;
  -- Approving the same request again (a second click) keeps its one approval.
  select l.id into v_id from public.agent_logins l where l.user_id = auth.uid() and l.request_id = approve_agent_login.request_id;
  if v_id is not null then
    return jsonb_build_object('login', v_id, 'redirect_uri', v_redirect);
  end if;
  if (select count(*) from public.agent_logins l
      where l.user_id = auth.uid() and l.session_id is null and l.request_expires_at > now()) >= 5 then
    raise exception 'Too many agent sign-ins are waiting. Wait a few minutes and try again.' using errcode = '54000';
  end if;
  if (select count(*) from public.agent_logins l where l.user_id = auth.uid()) >= 50 then
    raise exception 'Too many agents are connected. Remove some in Settings first.' using errcode = '54000';
  end if;
  insert into public.agent_logins (user_id, request_id, client_id, client_name, request_expires_at, mfa_approved,
                                   access, device_ids, idle_days)
    values (auth.uid(), approve_agent_login.request_id, v_client,
            left(regexp_replace(coalesce(v_name, ''), '[[:cntrl:]]', '', 'g'), 200), v_expires, v_mfa,
            v_access, v_devices, approve_agent_login.idle_days)
    returning id into v_id;
  return jsonb_build_object('login', v_id, 'redirect_uri', v_redirect);
end $$;

-- Changes what a connection may do and how long it stays unused. Taking something away needs your sign-in; letting it
-- use computers, or other computers, needs an established two-factor sign-in, and an approval made with one.
create function public.update_agent_login(login uuid, access text, computers uuid[] default null, idle_days integer default 90)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  l public.agent_logins;
  v_devices uuid[];
begin
  if not private.planner_session_ok() then
    raise exception 'Complete sign-in first.' using errcode = '42501';
  end if;
  select x.* into l from public.agent_logins x where x.id = update_agent_login.login and x.user_id = auth.uid() for update;
  if l.id is null then
    raise exception 'That agent is already disconnected.' using errcode = 'P0002';
  end if;
  if update_agent_login.access is null or update_agent_login.access not in ('read', 'plan', 'computers') then
    raise exception 'Choose what the agent may do.' using errcode = '22023';
  end if;
  if update_agent_login.idle_days is not null and update_agent_login.idle_days not in (30, 90, 365) then
    raise exception 'Choose 30, 90 or 365 days, or never.' using errcode = '22023';
  end if;
  if update_agent_login.access = 'computers' then
    if not l.mfa_approved then
      raise exception 'This agent was allowed without two-factor sign-in, so it can''t use your computers. Disconnect it and allow it again from a sign-in with your code.'
        using errcode = '42501';
    end if;
    v_devices := private.agent_devices(update_agent_login.computers);
    -- More than before (computers at all, all of them, or one it didn't have) needs computer access.
    if (l.access <> 'computers' or (l.device_ids is not null and (v_devices is null or not v_devices <@ l.device_ids)))
       and not private.computer_session_ok() then
      raise exception 'Letting an agent use more of your computers needs an established two-factor sign-in. Sign in again with your code.'
        using errcode = '42501';
    end if;
  end if;
  -- When it was last used stays as it is: one already past its limit was signed out when Settings listed it.
  update public.agent_logins x
    set access = update_agent_login.access, device_ids = v_devices, idle_days = update_agent_login.idle_days
    where x.id = l.id;
end $$;

-- Binding, as before, and a bound approval starts its time from then.
create or replace function private.bind_agent_logins(account uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  l record;
  v_sessions uuid[];
begin
  for l in select x.id, x.request_id, x.client_id, x.approved_at, x.request_expires_at from public.agent_logins x
           where x.user_id = account and x.session_id is null
           order by x.approved_at
           for update skip locked loop
    if exists (select 1 from auth.oauth_authorizations a where a.authorization_id = l.request_id) then
      -- Not exchanged: still waiting for the agent, or never used.
      if l.request_expires_at < now() - interval '1 day' then
        delete from public.agent_logins x where x.id = l.id;
      end if;
      continue;
    end if;
    select array_agg(s.id) into v_sessions from auth.sessions s
      where s.user_id = account and s.oauth_client_id = l.client_id
        and s.created_at >= l.approved_at and s.created_at <= l.request_expires_at + interval '5 seconds'
        and not exists (select 1 from public.agent_logins y where y.session_id = s.id);
    if coalesce(cardinality(v_sessions), 0) = 1 then
      update public.agent_logins x set session_id = v_sessions[1], claimed_at = now(), last_used_at = now() where x.id = l.id;
    elsif coalesce(cardinality(v_sessions), 0) > 1 then
      delete from auth.sessions s where s.id = any (v_sessions) and s.user_id = account;
      delete from public.agent_logins x where x.id = l.id;
    elsif l.request_expires_at < now() - interval '1 day' then
      delete from public.agent_logins x where x.id = l.id;
    end if;
  end loop;
end $$;

-- Signs out the account's approvals unused past their limit: their sign-in ends, and the approval goes.
create function private.end_idle_agent_logins(account uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  with idle as (
    delete from public.agent_logins l
      where l.user_id = account and l.session_id is not null and l.idle_days is not null
        and coalesce(l.last_used_at, l.claimed_at) <= now() - make_interval(days => l.idle_days)
      returning l.session_id
  )
  delete from auth.sessions s using idle where s.id = idle.session_id and s.user_id = account;
end $$;
revoke execute on function private.end_idle_agent_logins(uuid) from public, anon, authenticated;

-- Called by the MCP server with an agent's own token: what its connection may do, once its sign-in is bound to an
-- approval (binding what can be bound first), or null. Notes that the agent used PacedMind, and signs out one unused
-- past its limit.
create function public.claim_agent_scope() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_session uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  v_client uuid := nullif(auth.jwt() ->> 'client_id', '')::uuid;
  l public.agent_logins;
begin
  if v_session is null or v_client is null or auth.uid() is null then
    return null;
  end if;
  if not exists (select 1 from public.agent_logins x where x.session_id = v_session and x.user_id = auth.uid() and x.client_id = v_client) then
    perform private.bind_agent_logins(auth.uid());
  end if;
  select x.* into l from public.agent_logins x
    join auth.sessions s on s.id = x.session_id and s.user_id = x.user_id and s.oauth_client_id = x.client_id
    where x.session_id = v_session and x.user_id = auth.uid() and x.client_id = v_client
      and (s.not_after is null or s.not_after > now());
  if l.id is null then
    return null;
  end if;
  if l.idle_days is not null and coalesce(l.last_used_at, l.claimed_at) <= now() - make_interval(days => l.idle_days) then
    perform private.end_idle_agent_logins(auth.uid());
    return null;
  end if;
  if l.last_used_at is null or l.last_used_at < now() - interval '5 minutes' then
    update public.agent_logins x set last_used_at = now() where x.id = l.id;
  end if;
  return jsonb_build_object(
    'access', l.access,
    'computers', case when l.access <> 'computers' or not l.mfa_approved then 'none' when l.device_ids is null then 'all' else 'some' end);
end $$;

-- As before, for the app that calls it: true once the sign-in counts.
create or replace function public.claim_agent_login() returns boolean
language sql security definer set search_path = '' as $$
  select public.claim_agent_scope() is not null
$$;

-- The agents you allowed, with what each may do and when it was last used. Approvals whose sign-in ended elsewhere
-- (signing out everywhere) or that went unused past their limit go away here.
drop function public.connected_agents();
create function public.connected_agents()
returns table (id uuid, client_name text, approved_at timestamptz, claimed_at timestamptz, access text, computers uuid[],
               idle_days integer, last_used_at timestamptz, mfa_approved boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
begin
  if not private.planner_session_ok() then
    raise exception 'Complete sign-in first.' using errcode = '42501';
  end if;
  perform private.bind_agent_logins(auth.uid());
  perform private.end_idle_agent_logins(auth.uid());
  delete from public.agent_logins l
    where l.user_id = auth.uid() and l.session_id is not null
      and not exists (
        select 1 from auth.sessions s
        where s.id = l.session_id and s.user_id = l.user_id and (s.not_after is null or s.not_after > now()));
  return query
    select l.id, l.client_name, l.approved_at, l.claimed_at, l.access, l.device_ids, l.idle_days, l.last_used_at, l.mfa_approved
    from public.agent_logins l
    where l.user_id = auth.uid() order by l.approved_at desc;
end $$;

revoke execute on function public.approve_agent_login(text, text, uuid[], integer), public.update_agent_login(uuid, text, uuid[], integer),
  public.claim_agent_scope(), public.connected_agents() from public, anon;
grant execute on function public.approve_agent_login(text, text, uuid[], integer), public.update_agent_login(uuid, text, uuid[], integer),
  public.claim_agent_scope(), public.connected_agents() to authenticated;

-- Settings refreshes when an agent is allowed, signs in, changes what it may do or goes; not each time it's used.
drop trigger if exists agent_logins_bump on public.agent_logins;
create trigger agent_logins_bump after insert or delete or update of session_id, claimed_at, access, device_ids, idle_days
  on public.agent_logins for each row execute function private.bump_version();
