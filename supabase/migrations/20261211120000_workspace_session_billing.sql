-- A member's agent work on a shared task may also be written on the workspace owners' Cloud, as the task itself is.
--
-- Team workspaces made shared rows writable while one of the workspace's owners' Cloud may write ("the owner pays for
-- the team", *_team_workspaces.sql), but sessions, their events, their questions and requests to start or steer them
-- on a computer kept the statement trigger that asks only for the caller's own Cloud. So a member without a plan could
-- change a shared task, yet not start, report on or finish work on it (start_task, report_progress, finish_task,
-- start_session refused with PT402), although the owner pays.
--
-- Those rows stay personal (each account sees only its own), so the account's own Cloud still lets it write them. What
-- changes: on a shared task, while the account is still a member of the task's workspace, one of the workspace's owners'
-- Cloud lets it too. Someone who left or was removed keeps their sessions (private.member_left) but writes them on their
-- own Cloud again, like any personal row. A session and a request to a computer follow their task; a session's events
-- and questions follow their session's task.

create function private.require_cloud_task(task bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  ws uuid;
begin
  if private.cloud_writable() then
    return;
  end if;
  select t.workspace_id into ws from public.tasks t where t.id = task;
  if ws is not null and private.is_workspace_member(ws, auth.uid()) then
    if not private.workspace_writable(ws) then
      raise exception 'This team workspace is read-only: its owner''s PacedMind Cloud has ended.' using errcode = 'PT402';
    end if;
    return;
  end if;
  raise exception 'PacedMind Cloud is read-only: subscribe to keep working in it, or move your data to this computer.'
    using errcode = 'PT402';
end $$;

-- Only statements a session sends itself, as private.require_cloud() and private.require_cloud_row(). The task of a
-- session or a request has passed sessions_0_references or launch_requests_0_references already (triggers run in name
-- order). Events and questions look only at the caller's own sessions, so the message says nothing about anyone else's;
-- their foreign key refuses another's session anyway.
create function private.require_cloud_session_row() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if pg_trigger_depth() = 1 and auth.uid() is not null then
    if tg_table_name in ('sessions', 'launch_requests') then
      perform private.require_cloud_task(new.task_id);
    else
      perform private.require_cloud_task(
        (select s.task_id from public.sessions s where s.id = new.session_id and s.user_id = auth.uid()));
    end if;
  end if;
  return new;
end $$;

drop trigger sessions_require_cloud on public.sessions;
create trigger sessions_require_cloud_row before insert or update on public.sessions
  for each row execute function private.require_cloud_session_row();
drop trigger session_events_require_cloud on public.session_events;
create trigger session_events_require_cloud_row before insert or update on public.session_events
  for each row execute function private.require_cloud_session_row();
-- Answering a question stays allowed on a read-only account (settling what already waits), so only asking is checked.
drop trigger session_asks_require_cloud on public.session_asks;
create trigger session_asks_require_cloud_row before insert on public.session_asks
  for each row execute function private.require_cloud_session_row();
-- Requests to a computer (start, resume, changes, continue, stop): settling them stays allowed, as before.
drop trigger launch_requests_require_cloud on public.launch_requests;
create trigger launch_requests_require_cloud_row before insert on public.launch_requests
  for each row execute function private.require_cloud_session_row();

revoke execute on function private.require_cloud_task(bigint), private.require_cloud_session_row()
  from public, anon, authenticated;
