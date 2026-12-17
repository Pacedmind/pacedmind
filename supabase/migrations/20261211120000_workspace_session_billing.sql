-- A member's agent work on a shared task follows the workspace owners' Cloud, as the task itself does.
--
-- Team workspaces made shared rows writable while one of the workspace's owners' Cloud may write ("the owner pays for
-- the team", *_team_workspaces.sql), but sessions, their events, their questions and requests to start or steer them
-- on a computer kept the statement trigger that asks only for the caller's own Cloud. So a member without a plan could
-- change a shared task, yet not start, report on or finish work on it (start_task, report_progress, finish_task,
-- start_session refused with PT402), although the owner pays.
--
-- Those rows stay personal (each account sees only its own); what changes is whose Cloud lets them be written, by
-- their task, as for the shared rows themselves (private.require_cloud_row):
-- - a task in a workspace the account is a member of: one of the workspace's owners' Cloud, whatever the account's
--   own plan, so work on a shared task starts and stops with the task itself and is never written halfway (a session
--   or its report, but not the task);
-- - any other task (a personal one, or one of a workspace the account left or was removed from, whose sessions
--   private.member_left leaves in place): the account's own Cloud, as before.
-- A session and a request to a computer follow their task; a session's events and questions follow their session's.
-- Asking a computer to stop a session is never refused for billing: it starts nothing, and an agent must be stoppable
-- whoever pays.

create function private.require_cloud_task(task bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  ws uuid;
begin
  select t.workspace_id into ws from public.tasks t where t.id = task;
  if ws is not null and private.is_workspace_member(ws, auth.uid()) then
    if not private.workspace_writable(ws) then
      raise exception 'This team workspace is read-only: its owner''s PacedMind Cloud has ended.' using errcode = 'PT402';
    end if;
  elsif not private.cloud_writable() then
    raise exception 'PacedMind Cloud is read-only: subscribe to keep working in it, or move your data to this computer.'
      using errcode = 'PT402';
  end if;
end $$;

-- Only statements a session sends itself, as private.require_cloud() and private.require_cloud_row(). The triggers are
-- named to run first among the row triggers (name order), so a read-only account gets PT402 before the rows' own
-- checks (the statement triggers of agents' read-only access still come first). That tells nothing about others' rows:
-- a workspace's message only goes to its members, and events and questions look only at the caller's own sessions; the
-- reference checks and foreign keys refuse anyone else's rows afterwards. An update that moves a row to another task
-- or session needs both the old one's plan and the new one's, so a row can't be written by moving it to where the
-- writing is allowed.
create function private.require_cloud_session_row() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if pg_trigger_depth() = 1 and auth.uid() is not null then
    if tg_table_name = 'launch_requests' then
      -- Stopping an agent starts nothing, and must work whoever pays: it's never refused for billing.
      if new.kind = 'stop' then
        return new;
      end if;
    end if;
    if tg_table_name in ('sessions', 'launch_requests') then
      perform private.require_cloud_task(new.task_id);
      if tg_op = 'UPDATE' and new.task_id is distinct from old.task_id then
        perform private.require_cloud_task(old.task_id);
      end if;
    else
      perform private.require_cloud_task(
        (select s.task_id from public.sessions s where s.id = new.session_id and s.user_id = auth.uid()));
      if tg_op = 'UPDATE' and new.session_id is distinct from old.session_id then
        perform private.require_cloud_task(
          (select s.task_id from public.sessions s where s.id = old.session_id and s.user_id = auth.uid()));
      end if;
    end if;
  end if;
  return new;
end $$;

drop trigger sessions_require_cloud on public.sessions;
create trigger sessions_0_billing before insert or update on public.sessions
  for each row execute function private.require_cloud_session_row();
drop trigger session_events_require_cloud on public.session_events;
create trigger session_events_0_billing before insert or update on public.session_events
  for each row execute function private.require_cloud_session_row();
-- Answering a question stays allowed on a read-only account (settling what already waits), so only asking is checked.
drop trigger session_asks_require_cloud on public.session_asks;
create trigger session_asks_0_billing before insert on public.session_asks
  for each row execute function private.require_cloud_session_row();
-- Requests to a computer (start, resume, changes, continue; stop isn't checked): settling them stays allowed, as before.
drop trigger launch_requests_require_cloud on public.launch_requests;
create trigger launch_requests_0_billing before insert on public.launch_requests
  for each row execute function private.require_cloud_session_row();

revoke execute on function private.require_cloud_task(bigint), private.require_cloud_session_row()
  from public, anon, authenticated;
