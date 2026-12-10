-- Agents looking after sessions: continue and stop requests, the agent's name on them, a task's recovery, and agents
-- answering the questions a computer lets them answer. Rolled back.
begin;
do $test$
declare
  account uuid := gen_random_uuid(); outsider uuid := gen_random_uuid();
  factor uuid := gen_random_uuid();
  mac_s uuid := gen_random_uuid(); web_s uuid := gen_random_uuid();
  mac uuid := gen_random_uuid(); pc uuid := gen_random_uuid();
  agent uuid := gen_random_uuid(); client uuid := gen_random_uuid();
  plain_agent uuid := gen_random_uuid(); plain_client uuid := gen_random_uuid();
  now_s bigint := extract(epoch from now())::bigint;
  area uuid; task bigint; request uuid; q uuid; p uuid; n integer; r record;
  mac_claims text; web_claims text; web_fresh text; agent_claims text; plain_claims text;
begin
  insert into auth.users(instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', account, 'authenticated', 'authenticated', 'control@example.invalid', '', now(), '{}', '{}', now(), now()),
           ('00000000-0000-0000-0000-000000000000', outsider, 'authenticated', 'authenticated', 'control-other@example.invalid', '', now(), '{}', '{}', now(), now());
  insert into auth.mfa_factors(id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
    values(factor, account, 'Control fixture', 'totp', 'verified', now() - interval '1 day', now(), 'x');
  insert into auth.sessions(id, user_id, created_at, updated_at, aal, factor_id)
    values (mac_s, account, now() - interval '1 hour', now(), 'aal2', factor), (web_s, account, now() - interval '1 hour', now(), 'aal2', factor);
  -- The PC takes requests without a code; the Mac wants one.
  insert into public.devices(id, user_id, name, platform, auth_session_id, remote_code)
    values (mac, account, 'Mac', 'macos', mac_s, true), (pc, account, 'PC', 'windows', null, false);
  select id into area from public.areas where user_id = account and key = 'WRK';
  insert into public.tasks(user_id, key, area_id, title, created_at, updated_at)
    values (account, '', area, 'Agent work', '2026-12-08T10:00:00', '2026-12-08T10:00:00') returning id into task;
  insert into public.sessions(id, user_id, task_id, agent, device_id, status, started_at)
    values ('0123456789abcdef', account, task, 'claude', pc, 'running', '2026-12-08T10:00:00'),
           ('fedcba9876543210', account, task, 'claude', mac, 'running', '2026-12-08T10:00:00');

  insert into auth.oauth_clients(id, registration_type, redirect_uris, grant_types, client_name, client_type, token_endpoint_auth_method)
    values(client, 'dynamic', 'http://localhost:1/callback', 'authorization_code,refresh_token', 'ChatGPT', 'public', 'none'),
          (plain_client, 'dynamic', 'http://localhost:1/callback', 'authorization_code,refresh_token', 'Planner only', 'public', 'none');
  insert into auth.sessions(id, user_id, created_at, updated_at, aal, oauth_client_id)
    values(agent, account, now(), now(), 'aal1', client), (plain_agent, account, now(), now(), 'aal1', plain_client);
  insert into public.agent_logins(user_id, request_id, client_id, client_name, request_expires_at, session_id, claimed_at, mfa_approved)
    values(account, 'control-consent', client, '  ChatGPT ', now() + interval '2 minutes', agent, now(), true),
          (account, 'control-plain', plain_client, 'Planner only', now() + interval '2 minutes', plain_agent, now(), false);

  mac_claims := jsonb_build_object('sub', account, 'session_id', mac_s, 'role', 'authenticated', 'aal', 'aal2')::text;
  web_claims := jsonb_build_object('sub', account, 'session_id', web_s, 'role', 'authenticated', 'aal', 'aal2')::text;
  web_fresh := (web_claims::jsonb || jsonb_build_object('amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', now_s - 10))))::text;
  agent_claims := jsonb_build_object('sub', account, 'session_id', agent, 'client_id', client, 'role', 'authenticated', 'aal', 'aal1')::text;
  plain_claims := jsonb_build_object('sub', account, 'session_id', plain_agent, 'client_id', plain_client, 'role', 'authenticated', 'aal', 'aal1')::text;

  /* ---------- requests: continue and stop ---------- */

  perform set_config('request.jwt.claims', agent_claims, true);
  set local role authenticated;
  -- An agent asks to go on with a session, with a message, and to stop one, on a computer without a code.
  insert into public.launch_requests(device_id, task_id, agent, kind, target_session_id, changes)
    values (pc, task, 'claude', 'continue', '0123456789abcdef', '  Go on with the tests  ') returning id into request;
  select * into r from public.launch_requests where id = request;
  if r.requested_via <> 'agent' or r.agent_session <> agent or r.fresh_code or r.changes <> 'Go on with the tests'
     or r.agent_name is distinct from 'ChatGPT' then
    raise exception 'Continue request defaults were not the database''s: % % %', r.requested_via, r.changes, r.agent_name;
  end if;
  insert into public.launch_requests(device_id, task_id, agent, kind, target_session_id)
    values (pc, task, 'claude', 'stop', '0123456789abcdef');
  insert into public.launch_requests(device_id, task_id, agent, kind, target_session_id)
    values (pc, task, 'claude', 'continue', '0123456789abcdef');
  -- A new session's request carries the agent's name too, and nobody sets it.
  insert into public.launch_requests(device_id, task_id, agent) values (pc, task, 'claude') returning id into request;
  if (select agent_name from public.launch_requests where id = request) is distinct from 'ChatGPT' then
    raise exception 'A start request lost the agent''s name';
  end if;
  insert into public.launch_requests(device_id, task_id, agent, agent_name) values (pc, task, 'claude', 'Someone else') returning id into request;
  if (select agent_name from public.launch_requests where id = request) is distinct from 'ChatGPT' then
    raise exception 'An agent named itself something else';
  end if;
  begin
    insert into public.launch_requests(device_id, task_id, agent, execute_account_id)
      values (pc, task, 'claude', 'claude-work');
    raise exception 'An agent chose an Execute account';
  exception when check_violation then null; end;
  -- Stopping takes no message; resuming and sending changes stay the user's.
  begin
    insert into public.launch_requests(device_id, task_id, agent, kind, target_session_id, changes)
      values (pc, task, 'claude', 'stop', '0123456789abcdef', 'Stop now');
    raise exception 'A stop request carried a message';
  exception when check_violation then null; end;
  begin
    insert into public.launch_requests(device_id, task_id, agent, kind, target_session_id, changes)
      values (pc, task, 'claude', 'changes', '0123456789abcdef', 'Change it');
    raise exception 'An agent sent changes';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.launch_requests(device_id, task_id, agent, kind, target_session_id)
      values (pc, task, 'claude', 'resume', '0123456789abcdef');
    raise exception 'An agent resumed a session';
  exception when insufficient_privilege then null; end;
  -- Going on needs the session's own computer, task and agent, and a computer that takes requests without a code.
  begin
    insert into public.launch_requests(device_id, task_id, agent, kind, target_session_id)
      values (pc, task, 'claude', 'continue', 'fedcba9876543210');
    raise exception 'Continued a session of another computer';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.launch_requests(device_id, task_id, agent, kind, target_session_id)
      values (pc, task, 'codex', 'stop', '0123456789abcdef');
    raise exception 'Stopped a session as another agent';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.launch_requests(device_id, task_id, agent, kind, target_session_id)
      values (mac, task, 'claude', 'stop', 'fedcba9876543210');
    raise exception 'An agent asked a computer that wants a code';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.launch_requests(device_id, task_id, agent, kind) values (pc, task, 'claude', 'continue');
    raise exception 'Continued no session';
  exception when check_violation then null; end;
  reset role;

  -- An agent approved without two-factor asks nothing.
  perform set_config('request.jwt.claims', plain_claims, true);
  set local role authenticated;
  begin
    insert into public.launch_requests(device_id, task_id, agent, kind, target_session_id)
      values (pc, task, 'claude', 'stop', '0123456789abcdef');
    raise exception 'A planner-only agent stopped a session';
  exception when insufficient_privilege then null; end;
  reset role;

  -- A person's request names no agent.
  perform set_config('request.jwt.claims', web_fresh, true);
  set local role authenticated;
  insert into public.launch_requests(device_id, task_id, agent, kind, target_session_id)
    values (mac, task, 'claude', 'continue', 'fedcba9876543210') returning id into request;
  select * into r from public.launch_requests where id = request;
  if r.agent_name is not null or r.agent_session is not null or not r.fresh_code then
    raise exception 'A person''s request was taken for an agent''s';
  end if;
  -- A desktop app asking for its own agent names it; a person's own request names nobody.
  insert into public.launch_requests(device_id, task_id, agent, requested_via, agent_name) values (pc, task, 'claude', 'agent', 'Claude Code')
    returning id into request;
  if (select agent_name from public.launch_requests where id = request) is distinct from 'Claude Code' then
    raise exception 'The desktop app''s agent lost its name';
  end if;
  insert into public.launch_requests(device_id, task_id, agent, requested_via, agent_name) values (pc, task, 'claude', 'web', 'Claude Code')
    returning id into request;
  if (select agent_name from public.launch_requests where id = request) is not null then
    raise exception 'A person''s request named an agent';
  end if;

  -- A person's selected account travels with the start request and can't be changed afterward.
  insert into public.launch_requests(device_id, task_id, agent, execute_account_id)
    values (mac, task, 'claude', 'claude-work') returning id into request;
  if (select execute_account_id from public.launch_requests where id = request) is distinct from 'claude-work' then
    raise exception 'The start request lost the selected Execute account';
  end if;
  begin
    update public.launch_requests set execute_account_id = 'claudeAgent' where id = request;
    raise exception 'The selected Execute account could be changed';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.launch_requests(device_id, task_id, agent, execute_account_id)
      values (mac, task, 'claude', 'bad/id');
    raise exception 'A malformed Execute account id was accepted';
  exception when check_violation then null; end;
  begin
    insert into public.launch_requests(device_id, task_id, agent, surface, execute_account_id)
      values (mac, task, 'claude', 'cloud', 'claude-work');
    raise exception 'A cloud launch chose a local Execute account';
  exception when check_violation then null; end;

  /* ---------- sessions: who asked, and a task's recovery ---------- */

  update public.sessions set requested_by = 'ChatGPT' where id = '0123456789abcdef';
  begin
    update public.sessions set requested_by = E'Bad\nname' where id = '0123456789abcdef';
    raise exception 'A name with a line break was taken';
  exception when check_violation then null; end;
  update public.tasks set recovery = '{"limit": "wait", "stall": "nudge"}' where id = task;
  update public.tasks set recovery = '{}' where id = task;
  update public.tasks set recovery = null where id = task;
  foreach r in array array[row('{"limit": "start over"}'::text), row('{"stall": "nudge", "run": "rm -rf"}'::text), row('["wait"]'::text),
                           row('{"limit": ["wait"]}'::text)] loop
    begin
      update public.tasks set recovery = r.f1::jsonb where id = task;
      raise exception 'Recovery % was taken', r.f1;
    exception when check_violation then null; end;
  end loop;
  reset role;

  /* ---------- questions agents may answer ---------- */

  update public.devices set auth_session_id = mac_s where id = mac;
  perform set_config('request.jwt.claims', mac_claims, true);
  set local role authenticated;
  insert into public.session_asks(session_id, device_id, kind, text, agent_ok, expires_at)
    values ('fedcba9876543210', mac, 'question', 'Which database?', true, now() + interval '20 minutes') returning id into q;
  insert into public.session_asks(session_id, device_id, kind, tool, text, expires_at)
    values ('fedcba9876543210', mac, 'permission', 'Bash', 'rm -rf build', now() + interval '20 minutes') returning id into p;
  begin
    insert into public.session_asks(session_id, device_id, kind, tool, text, agent_ok, expires_at)
      values ('fedcba9876543210', mac, 'permission', 'Bash', 'ls', true, now() + interval '20 minutes');
    raise exception 'A permission was offered to agents';
  exception when check_violation then null; end;
  reset role;

  perform set_config('request.jwt.claims', agent_claims, true);
  set local role authenticated;
  -- The agent sees the question it may answer, never the permission.
  select count(*) into n from public.session_asks;
  if n <> 1 then raise exception 'An agent saw % asks', n; end if;
  update public.session_asks set status = 'answered', answer = 'deny' where id = p;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'An agent answered a permission'; end if;
  begin
    update public.session_asks set status = 'withdrawn' where id = q;
    raise exception 'An agent withdrew a question';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.session_asks(session_id, device_id, kind, text, agent_ok, expires_at)
      values ('fedcba9876543210', mac, 'question', 'Fake question', true, now() + interval '20 minutes');
    raise exception 'An agent asked';
  exception when insufficient_privilege then null; end;
  update public.session_asks set status = 'answered', answer = 'Postgres' where id = q;
  select * into r from public.session_asks where id = q;
  if r.answered_via <> 'agent' or r.answer <> 'Postgres' then raise exception 'The agent''s answer wasn''t recorded as its own'; end if;
  begin
    update public.session_asks set status = 'answered', answer = 'SQLite' where id = q;
    raise exception 'Answered twice';
  exception when insufficient_privilege then null; end;
  reset role;

  -- A question the computer didn't offer to agents stays the user's, and a planner-only agent answers nothing.
  perform set_config('request.jwt.claims', mac_claims, true);
  set local role authenticated;
  insert into public.session_asks(session_id, device_id, kind, text, expires_at)
    values ('fedcba9876543210', mac, 'question', 'Ship it?', now() + interval '20 minutes') returning id into q;
  reset role;
  perform set_config('request.jwt.claims', agent_claims, true);
  set local role authenticated;
  update public.session_asks set status = 'answered', answer = 'Yes' where id = q;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'An agent answered a question its computer kept'; end if;
  reset role;
  perform set_config('request.jwt.claims', mac_claims, true);
  set local role authenticated;
  insert into public.session_asks(session_id, device_id, kind, text, agent_ok, expires_at)
    values ('fedcba9876543210', mac, 'question', 'Which port?', true, now() + interval '20 minutes') returning id into p;
  reset role;
  perform set_config('request.jwt.claims', plain_claims, true);
  set local role authenticated;
  update public.session_asks set status = 'answered', answer = '8080' where id = p;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'A planner-only agent answered'; end if;
  reset role;
  -- A person's answer from elsewhere still needs a fresh code, and says it came from elsewhere.
  perform set_config('request.jwt.claims', web_claims, true);
  set local role authenticated;
  begin
    update public.session_asks set status = 'answered', answer = 'Yes' where id = q;
    raise exception 'Answered from elsewhere without a code';
  exception when insufficient_privilege then null; end;
  reset role;
  perform set_config('request.jwt.claims', web_fresh, true);
  set local role authenticated;
  update public.session_asks set status = 'answered', answer = 'Yes' where id = q;
  if (select answered_via from public.session_asks where id = q) <> 'elsewhere' then raise exception 'A person''s answer was the agent''s'; end if;
  reset role;

  -- Nothing of another account.
  perform set_config('request.jwt.claims', (agent_claims::jsonb || jsonb_build_object('sub', outsider))::text, true);
  set local role authenticated;
  select count(*) into n from public.session_asks;
  if n <> 0 then raise exception 'Cross-account asks read'; end if;
  begin
    insert into public.launch_requests(device_id, task_id, agent, kind, target_session_id)
      values (pc, task, 'claude', 'stop', '0123456789abcdef');
    raise exception 'Stopped another account''s session';
  exception when insufficient_privilege or foreign_key_violation or check_violation then null; end;
  reset role;
end $test$;
rollback;
