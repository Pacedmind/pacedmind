-- Agents that look after their sessions (PacedMind Cloud's MCP server: continue_session, stop_session, move_session,
-- answer_question; the recovery a task asks for; which agent asked for a session).
--
-- 1. Requests to a computer get two more kinds: `continue` (a session that waits, hit a usage limit or stopped without
--    handing back goes on, with an optional message) and `stop` (the session's agent is interrupted). An approved agent
--    may ask for these as for `start`, under the same rules: never with a fresh code, so only a computer whose code is
--    switched off takes them, and that computer's own setting for requests from elsewhere decides (requests.ts).
--    Resuming a session and sending it back with changes stay the user's.
-- 2. A request records which agent asked (`agent_name`, from the approved sign-in's client name), and a session the
--    computer started for it says so (`sessions.requested_by`), for the marker next to it. Both are labels only.
-- 3. A task can ask what its sessions do on their own (`tasks.recovery`): go on after a usage limit resets, and be
--    reminded once to go on when a turn ends without a hand-back. The computer does it with fixed texts.
-- 4. A computer can let approved agents answer its sessions' questions (ask_user), never a permission: `agent_ok` is
--    that computer's setting when it asked, copied for the database; the computer checks its own setting again.

/* ---------- 1 and 2. requests: continue and stop, and the agent that asked ---------- */

alter table public.launch_requests drop constraint launch_requests_kind_check;
alter table public.launch_requests add constraint launch_requests_kind_check
  check (kind in ('start', 'resume', 'changes', 'continue', 'stop'));

alter table public.launch_requests drop constraint launch_requests_kind_shape;
alter table public.launch_requests add constraint launch_requests_kind_shape check (
  (kind = 'start' and target_session_id is null and changes is null)
  or (kind = 'resume' and target_session_id is not null and changes is null)
  or (kind = 'changes' and target_session_id is not null and changes is not null)
  -- The message to send with it, if any, as `changes`.
  or (kind = 'continue' and target_session_id is not null and (changes is null or char_length(changes) <= 4000))
  or (kind = 'stop' and target_session_id is not null and changes is null)
);

-- For an approved agent's request, the trigger below sets it from the agent's sign-in, whatever was sent. A desktop app
-- asking for its own agent (requested_via 'agent', from its two-factor session) names that agent itself.
alter table public.launch_requests add column agent_name text
  check (char_length(agent_name) between 1 and 60 and agent_name !~ '[[:cntrl:]]');
grant insert (agent_name) on public.launch_requests to authenticated;

create or replace function private.launch_request_defaults() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_task bigint;
  v_agent text;
  v_device uuid;
  v_person boolean := private.session_ok();
begin
  if not exists (select 1 from public.devices d where d.id = new.device_id and d.user_id = new.user_id and d.revoked_at is null) then
    raise exception 'That computer is signed out of PacedMind.' using errcode = '42501';
  end if;
  if (select count(*) from public.launch_requests r
      where r.user_id = new.user_id and r.status = 'pending' and r.expires_at > now()) >= 10 then
    raise exception 'Too many session requests are waiting. Wait for them to start or expire.' using errcode = '54000';
  end if;
  if v_person then
    new.agent_session := null;
    new.agent_name := case when new.requested_via = 'agent'
      then nullif(left(btrim(regexp_replace(coalesce(new.agent_name, ''), '[[:cntrl:]]', '', 'g')), 60), '') end;
  else
    -- An approved agent (the restrictive policy let nothing else through): new sessions, and going on with or
    -- stopping one.
    if new.kind not in ('start', 'continue', 'stop') then
      raise exception 'Agents ask for new sessions, and to go on with or stop one. Resuming a session or sending it back with changes is the user''s.' using errcode = '42501';
    end if;
    new.requested_via := 'agent';
    new.agent_session := nullif(auth.jwt() ->> 'session_id', '')::uuid;
    select nullif(left(btrim(regexp_replace(l.client_name, '[[:cntrl:]]', '', 'g')), 60), '') into new.agent_name
      from public.agent_logins l
      where l.session_id = new.agent_session and l.user_id = auth.uid()
      order by l.approved_at desc limit 1;
  end if;
  new.changes := nullif(btrim(new.changes, E' \t\r\n'), '');
  if new.kind = 'changes' and new.changes is null then
    raise exception 'Write what should change.' using errcode = '23514';
  end if;
  if new.target_session_id is not null then
    select s.task_id, s.agent, s.device_id into v_task, v_agent, v_device
      from public.sessions s where s.id = new.target_session_id and s.user_id = new.user_id;
    if not found or v_device is distinct from new.device_id then
      raise exception 'That session didn''t run on that computer. Its conversation is there.' using errcode = '42501';
    end if;
    -- is distinct from: a session whose task was deleted (task_id null) matches no request either.
    if v_task is distinct from new.task_id or v_agent is distinct from new.agent then
      raise exception 'That session belongs to another task or agent.' using errcode = '42501';
    end if;
  end if;
  new.fresh_code := v_person and private.recent_mfa(300);
  new.requested_at := now();
  new.expires_at := now() + interval '10 minutes';
  new.status := 'pending';
  new.decided_at := null;
  new.session_id := null;
  new.note := null;
  return new;
end $$;

alter table public.sessions add column requested_by text
  check (char_length(requested_by) between 1 and 60 and requested_by !~ '[[:cntrl:]]');

/* ---------- 3. what a task's sessions do on their own ---------- */

alter table public.tasks add column recovery jsonb;
alter table public.tasks add constraint tasks_recovery_check check (
  recovery is null or coalesce(
    jsonb_typeof(recovery) = 'object'
    and recovery - array['limit', 'stall'] = '{}'::jsonb
    and (recovery->'limit' is null or recovery->'limit' = '"wait"'::jsonb)
    and (recovery->'stall' is null or recovery->'stall' = '"nudge"'::jsonb),
    false
  )
);

/* ---------- 4. agents answering questions ---------- */

alter table public.session_asks add column agent_ok boolean not null default false;
-- Only questions: a permission is never an agent's to give.
alter table public.session_asks add constraint session_asks_agent_ok_check check (not agent_ok or kind = 'question');
alter table public.session_asks drop constraint session_asks_answered_via_check;
alter table public.session_asks add constraint session_asks_answered_via_check
  check (answered_via in ('computer', 'elsewhere', 'agent'));

grant insert (agent_ok) on public.session_asks to authenticated;

create or replace function private.session_ask_answered() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_computer boolean := private.is_own_computer(old.device_id);
  v_agent boolean := not v_computer and not private.session_ok() and private.agent_computer_ok();
begin
  if old.status <> 'pending' or new.status = 'pending' then
    raise exception 'This was answered already, or the agent stopped waiting for it.' using errcode = '42501';
  end if;
  if new.status in ('expired', 'withdrawn') then
    if not v_computer then
      raise exception 'Only the computer the session runs on withdraws what it asked.' using errcode = '42501';
    end if;
    new.answer := null;
    return new;
  end if;
  if now() >= old.expires_at then
    raise exception 'The agent stopped waiting for this answer.' using errcode = '42501';
  end if;
  if v_agent then
    if old.kind <> 'question' or not old.agent_ok then
      raise exception 'That computer doesn''t let agents answer this. Ask the user to answer it in PacedMind.' using errcode = '42501';
    end if;
  elsif not v_computer and not private.recent_mfa(300) then
    raise exception 'Enter a current two-factor code first.' using errcode = '42501';
  end if;
  new.answered_at := now();
  new.answered_via := case when v_computer then 'computer' when v_agent then 'agent' else 'elsewhere' end;
  return new;
end $$;

revoke execute on function private.session_ask_answered() from public, anon, authenticated;

-- Approved agents read and answer the questions their computer lets them answer, and nothing else of what sessions
-- ask. They never ask, expire or withdraw (the permissive policy and the trigger above keep that to the computer).
alter policy "Two-factor session" on public.session_asks
  using ((select private.computer_session_ok()) or ((select private.agent_computer_ok()) and kind = 'question' and agent_ok))
  with check ((select private.computer_session_ok()) or ((select private.agent_computer_ok()) and kind = 'question' and agent_ok));
