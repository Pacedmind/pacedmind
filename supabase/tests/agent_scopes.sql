-- What an agent connected to PacedMind Cloud may do (read, plan, computers, which computers), and connections that
-- end when unused. Rolled back.
begin;
do $test$
declare
  account uuid := gen_random_uuid(); outsider uuid := gen_random_uuid();
  factor uuid := gen_random_uuid(); other_factor uuid := gen_random_uuid();
  web_s uuid := gen_random_uuid(); new_s uuid := gen_random_uuid(); other_s uuid := gen_random_uuid();
  mac_old uuid := gen_random_uuid(); mac_new uuid := gen_random_uuid(); pc uuid := gen_random_uuid(); foreign_pc uuid := gen_random_uuid();
  read_c uuid := gen_random_uuid(); plan_c uuid := gen_random_uuid(); all_c uuid := gen_random_uuid();
  mac_c uuid := gen_random_uuid(); basic_c uuid := gen_random_uuid(); idle_c uuid := gen_random_uuid(); new_c uuid := gen_random_uuid();
  read_s uuid := gen_random_uuid(); plan_s uuid := gen_random_uuid(); all_s uuid := gen_random_uuid();
  mac_s uuid := gen_random_uuid(); basic_s uuid := gen_random_uuid(); idle_s uuid := gen_random_uuid();
  read_l uuid; plan_l uuid; mac_l uuid; basic_l uuid; idle_l uuid; new_l uuid;
  area uuid; task bigint; q uuid; n integer; r record; scope jsonb; used timestamptz;
  web_claims text; new_claims text;
begin
  insert into auth.users(instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', account, 'authenticated', 'authenticated', 'scopes@example.invalid', '', now(), '{}', '{}', now(), now()),
           ('00000000-0000-0000-0000-000000000000', outsider, 'authenticated', 'authenticated', 'scopes-other@example.invalid', '', now(), '{}', '{}', now(), now());
  insert into auth.mfa_factors(id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
    values (factor, account, 'Scopes fixture', 'totp', 'verified', now() - interval '1 day', now(), 'x'),
           (other_factor, outsider, 'Other fixture', 'totp', 'verified', now() - interval '1 day', now(), 'x');
  -- web_s: established two-factor sign-in (computer access). new_s: two-factor, but its factor is newer than the
  -- sign-in, so planner access only.
  insert into auth.sessions(id, user_id, created_at, updated_at, aal, factor_id)
    values (web_s, account, now() - interval '1 hour', now(), 'aal2', factor),
           (new_s, account, now() - interval '2 days', now(), 'aal2', factor),
           (other_s, outsider, now() - interval '1 hour', now(), 'aal2', other_factor);
  -- The Mac signed in twice (two entries, one name); all take requests without a code.
  insert into public.devices(id, user_id, name, platform, auth_session_id, remote_code, revoked_at)
    values (mac_old, account, 'Mac', 'macos', null, false, now() - interval '1 day'),
           (mac_new, account, ' mac ', 'macos', null, false, null),
           (pc, account, 'PC', 'windows', null, false, null),
           (foreign_pc, outsider, 'PC', 'windows', null, false, null);
  select id into area from public.areas where user_id = account and key = 'WRK';
  insert into public.tasks(user_id, key, area_id, title, created_at, updated_at)
    values (account, '', area, 'Scoped work', '2026-12-08T10:00:00', '2026-12-08T10:00:00') returning id into task;
  insert into public.sessions(id, user_id, task_id, agent, device_id, status, started_at)
    values ('0123456789abcdef', account, task, 'claude', pc, 'running', '2026-12-08T10:00:00'),
           ('fedcba9876543210', account, task, 'claude', mac_new, 'running', '2026-12-08T10:00:00');

  insert into auth.oauth_clients(id, registration_type, redirect_uris, grant_types, client_name, client_type, token_endpoint_auth_method)
    select c, 'dynamic', 'http://localhost:1/callback', 'authorization_code,refresh_token', name, 'public', 'none'
    from unnest(array[read_c, plan_c, all_c, mac_c, basic_c, idle_c, new_c], array['Reader', 'Planner', 'All', 'Mac only', 'Basic', 'Idle', 'New']) as x(c, name);
  insert into auth.sessions(id, user_id, created_at, updated_at, aal, oauth_client_id)
    values (read_s, account, now(), now(), 'aal1', read_c), (plan_s, account, now(), now(), 'aal1', plan_c),
           (all_s, account, now(), now(), 'aal1', all_c), (mac_s, account, now(), now(), 'aal1', mac_c),
           (basic_s, account, now(), now(), 'aal1', basic_c), (idle_s, account, now() - interval '40 days', now() - interval '40 days', 'aal1', idle_c);
  insert into public.agent_logins(user_id, request_id, client_id, client_name, request_expires_at, session_id, claimed_at, mfa_approved, access, device_ids)
    values (account, 'scope-read', read_c, 'Reader', now(), read_s, now(), true, 'read', null),
           (account, 'scope-plan', plan_c, 'Planner', now(), plan_s, now(), true, 'plan', null),
           (account, 'scope-all', all_c, 'All', now(), all_s, now(), true, 'computers', null),
           (account, 'scope-mac', mac_c, 'Mac only', now(), mac_s, now(), true, 'computers', array[mac_old]);
  -- Without saying: the most it may have, as before.
  insert into public.agent_logins(user_id, request_id, client_id, client_name, request_expires_at, session_id, claimed_at, mfa_approved)
    values (account, 'scope-basic', basic_c, 'Basic', now(), basic_s, now(), false);
  insert into public.agent_logins(user_id, request_id, client_id, client_name, request_expires_at, session_id, claimed_at, mfa_approved, idle_days)
    values (account, 'scope-idle', idle_c, 'Idle', now() - interval '40 days', idle_s, now() - interval '40 days', true, 30);
  select id into read_l from public.agent_logins where request_id = 'scope-read';
  select id into plan_l from public.agent_logins where request_id = 'scope-plan';
  select id into mac_l from public.agent_logins where request_id = 'scope-mac';
  select id into basic_l from public.agent_logins where request_id = 'scope-basic';
  select id into idle_l from public.agent_logins where request_id = 'scope-idle';
  if (select access from public.agent_logins where id = basic_l) <> 'plan'
     or (select access from public.agent_logins where request_id = 'scope-idle') <> 'computers'
     or (select last_used_at from public.agent_logins where id = basic_l) is null then
    raise exception 'An approval that didn''t say got the wrong access';
  end if;
  begin
    insert into public.agent_logins(user_id, request_id, client_id, request_expires_at, mfa_approved, access, device_ids)
      values (account, 'scope-bad', basic_c, now(), true, 'plan', array[pc]);
    raise exception 'A list of computers without computers';
  exception when check_violation then null; end;
  insert into public.session_asks(user_id, session_id, device_id, kind, text, agent_ok, expires_at)
    values (account, '0123456789abcdef', pc, 'question', 'Which port?', true, now() + interval '20 minutes') returning id into q;

  /* ---------- read: reads, changes nothing ---------- */

  perform set_config('request.jwt.claims', jsonb_build_object('sub', account, 'session_id', read_s, 'client_id', read_c, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  set local role authenticated;
  select count(*) into n from public.tasks where id = task;
  if n <> 1 then raise exception 'A read-only agent couldn''t read the plan'; end if;
  begin
    insert into public.tasks(key, area_id, title, created_at, updated_at) values ('', area, 'Sneaky', '2026-12-08T10:00:00', '2026-12-08T10:00:00');
    raise exception 'A read-only agent added a task';
  exception when sqlstate 'PT403' then null; end;
  begin
    update public.tasks set title = 'Renamed' where id = task;
    raise exception 'A read-only agent changed a task';
  exception when sqlstate 'PT403' then null; end;
  begin
    delete from public.tasks where id = task;
    raise exception 'A read-only agent deleted a task';
  exception when sqlstate 'PT403' then null; end;
  begin
    perform public.create_workspace('Read-only team');
    raise exception 'A read-only agent made a workspace';
  exception when sqlstate 'PT403' then null; end;
  begin
    insert into public.launch_requests(device_id, task_id, agent) values (pc, task, 'claude');
    raise exception 'A read-only agent asked a computer';
  exception when insufficient_privilege or sqlstate 'PT403' then null; end;
  scope := public.claim_agent_scope();
  if scope is distinct from '{"access": "read", "computers": "none"}'::jsonb then raise exception 'Read scope: %', scope; end if;
  reset role;

  /* ---------- plan: changes the plan, never the computers ---------- */

  perform set_config('request.jwt.claims', jsonb_build_object('sub', account, 'session_id', plan_s, 'client_id', plan_c, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  set local role authenticated;
  update public.tasks set title = 'Planned' where id = task;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'A planning agent couldn''t change a task'; end if;
  begin
    insert into public.launch_requests(device_id, task_id, agent) values (pc, task, 'claude');
    raise exception 'A planning agent asked a computer';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.folder_requests(device_id, area_id, folder) values (pc, area, '/tmp/work');
    raise exception 'A planning agent asked for a folder';
  exception when insufficient_privilege then null; end;
  select count(*) into n from public.session_asks;
  if n <> 0 then raise exception 'A planning agent saw a question'; end if;
  if public.can_control_computers() then raise exception 'A planning agent can control computers'; end if;
  scope := public.claim_agent_scope();
  if scope is distinct from '{"access": "plan", "computers": "none"}'::jsonb then raise exception 'Plan scope: %', scope; end if;
  reset role;

  -- An approval without two-factor made before keeps the plan only.
  perform set_config('request.jwt.claims', jsonb_build_object('sub', account, 'session_id', basic_s, 'client_id', basic_c, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  set local role authenticated;
  if public.claim_agent_scope() is distinct from '{"access": "plan", "computers": "none"}'::jsonb then raise exception 'Basic scope wasn''t the plan'; end if;
  if not public.claim_agent_login() then raise exception 'claim_agent_login no longer counts a bound sign-in'; end if;
  reset role;

  /* ---------- computers: all of them, or the ones picked ---------- */

  perform set_config('request.jwt.claims', jsonb_build_object('sub', account, 'session_id', all_s, 'client_id', all_c, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  set local role authenticated;
  insert into public.launch_requests(device_id, task_id, agent) values (pc, task, 'claude');
  insert into public.launch_requests(device_id, task_id, agent) values (mac_new, task, 'claude');
  select count(*) into n from public.session_asks;
  if n <> 1 then raise exception 'An agent with all computers saw % questions', n; end if;
  if public.claim_agent_scope() is distinct from '{"access": "computers", "computers": "all"}'::jsonb then raise exception 'All-computers scope'; end if;
  reset role;

  perform set_config('request.jwt.claims', jsonb_build_object('sub', account, 'session_id', mac_s, 'client_id', mac_c, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  set local role authenticated;
  -- It picked the Mac's earlier entry; the Mac signed in again since, and is still the Mac.
  insert into public.launch_requests(device_id, task_id, agent) values (mac_new, task, 'claude');
  insert into public.launch_requests(device_id, task_id, agent, kind, target_session_id) values (mac_new, task, 'claude', 'stop', 'fedcba9876543210');
  insert into public.folder_requests(device_id, area_id, folder) values (mac_new, area, '/tmp/work');
  insert into public.task_note_requests(device_id, task_id, task_created_at, display_id) values (mac_new, task, '2026-12-08T10:00:00', '2');
  begin
    insert into public.launch_requests(device_id, task_id, agent) values (pc, task, 'claude');
    raise exception 'An agent asked a computer it wasn''t given';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.launch_requests(device_id, task_id, agent, kind, target_session_id) values (pc, task, 'claude', 'stop', '0123456789abcdef');
    raise exception 'An agent stopped a session on a computer it wasn''t given';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.folder_requests(device_id, area_id, folder) values (pc, area, '/tmp/work');
    raise exception 'An agent asked a folder of a computer it wasn''t given';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.task_note_requests(device_id, task_id, task_created_at, display_id, remember)
      values (pc, task, '2026-12-08T10:00:00', '2', false);
    raise exception 'An agent showed a note on a computer it wasn''t given';
  exception when insufficient_privilege then null; end;
  select count(*) into n from public.session_asks;
  if n <> 0 then raise exception 'An agent saw a question of a computer it wasn''t given'; end if;
  update public.session_asks set status = 'answered', answer = '8080' where id = q;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'An agent answered a question of a computer it wasn''t given'; end if;
  if public.claim_agent_scope() is distinct from '{"access": "computers", "computers": "some"}'::jsonb then raise exception 'Some-computers scope'; end if;
  reset role;

  /* ---------- unused past its limit ---------- */

  perform set_config('request.jwt.claims', jsonb_build_object('sub', account, 'session_id', idle_s, 'client_id', idle_c, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  set local role authenticated;
  select count(*) into n from public.tasks;
  if n <> 0 then raise exception 'An agent unused past its limit still read the plan'; end if;
  if public.claim_agent_scope() is not null then raise exception 'An agent unused past its limit still counted'; end if;
  reset role;
  if exists (select 1 from public.agent_logins where id = idle_l) or exists (select 1 from auth.sessions where id = idle_s) then
    raise exception 'An agent unused past its limit wasn''t signed out';
  end if;
  -- Using it notes when, at most every five minutes.
  update public.agent_logins set last_used_at = now() - interval '1 hour' where id = plan_l;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', account, 'session_id', plan_s, 'client_id', plan_c, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  set local role authenticated;
  perform public.claim_agent_scope();
  reset role;
  select last_used_at into used from public.agent_logins where id = plan_l;
  if used < now() - interval '1 minute' then raise exception 'Using an agent didn''t note it'; end if;

  /* ---------- allowing and changing ---------- */

  web_claims := jsonb_build_object('sub', account, 'session_id', web_s, 'role', 'authenticated', 'aal', 'aal2')::text;
  new_claims := jsonb_build_object('sub', account, 'session_id', new_s, 'role', 'authenticated', 'aal', 'aal2')::text;
  insert into auth.oauth_authorizations(id, authorization_id, client_id, user_id, redirect_uri, scope, status, created_at, expires_at)
    values (gen_random_uuid(), 'scope-consent', new_c, account, 'http://localhost:1/callback', 'email', 'pending', now(), now() + interval '3 minutes'),
           (gen_random_uuid(), 'scope-consent-2', new_c, account, 'http://localhost:1/callback', 'email', 'pending', now(), now() + interval '3 minutes');

  -- A sign-in without computer access can't give computers, and its default is the plan.
  perform set_config('request.jwt.claims', new_claims, true);
  set local role authenticated;
  begin
    perform public.approve_agent_login('scope-consent', 'computers');
    raise exception 'A sign-in without computer access gave an agent computers';
  exception when insufficient_privilege then null; end;
  new_l := (public.approve_agent_login('scope-consent') ->> 'login')::uuid;
  reset role;
  select * into r from public.agent_logins where id = new_l;
  if r.access <> 'plan' or r.mfa_approved or r.idle_days <> 90 then raise exception 'Default approval: % % %', r.access, r.mfa_approved, r.idle_days; end if;
  delete from public.agent_logins where id = new_l;

  perform set_config('request.jwt.claims', web_claims, true);
  set local role authenticated;
  foreach r in array array[row('{}'::uuid[]), row(array[foreign_pc]), row(array[pc, foreign_pc])] loop
    begin
      perform public.approve_agent_login('scope-consent', 'computers', r.f1);
      raise exception 'Computers % were taken', r.f1;
    exception when invalid_parameter_value then null; end;
  end loop;
  begin
    perform public.approve_agent_login('scope-consent', 'everything');
    raise exception 'An unknown access was taken';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.approve_agent_login('scope-consent', 'read', null, 7);
    raise exception 'Seven days was taken';
  exception when invalid_parameter_value then null; end;
  new_l := (public.approve_agent_login('scope-consent', 'computers', array[pc, pc], 365) ->> 'login')::uuid;
  select * into r from public.connected_agents() c where c.id = new_l;
  if r.access <> 'computers' or r.computers <> array[pc] or r.idle_days <> 365 or not r.mfa_approved or r.last_used_at is not null then
    raise exception 'Approval with computers: % % % %', r.access, r.computers, r.idle_days, r.mfa_approved;
  end if;
  -- The page's own default, from computer access: computers, all of them.
  if (select access from public.agent_logins where id = (public.approve_agent_login('scope-consent-2') ->> 'login')::uuid) <> 'computers' then
    raise exception 'An approval from computer access didn''t default to computers';
  end if;
  -- Changing: narrowing, widening and never.
  perform public.update_agent_login(new_l, 'read', array[pc], null);
  select * into r from public.connected_agents() c where c.id = new_l;
  if r.access <> 'read' or r.computers is not null or r.idle_days is not null then raise exception 'Narrowing: % % %', r.access, r.computers, r.idle_days; end if;
  perform public.update_agent_login(new_l, 'computers', array[mac_new], 30);
  begin
    perform public.update_agent_login(basic_l, 'computers', null, 90);
    raise exception 'An approval without two-factor was given computers';
  exception when insufficient_privilege then null; end;
  begin
    perform public.update_agent_login(new_l, 'plan', null, 45);
    raise exception 'Forty-five days was taken';
  exception when invalid_parameter_value then null; end;
  reset role;

  -- Without computer access: taking away works, giving more doesn't.
  perform set_config('request.jwt.claims', new_claims, true);
  set local role authenticated;
  begin
    perform public.update_agent_login(new_l, 'computers', null, 30);
    raise exception 'All computers given without computer access';
  exception when insufficient_privilege then null; end;
  begin
    perform public.update_agent_login(new_l, 'computers', array[mac_new, pc], 30);
    raise exception 'Another computer given without computer access';
  exception when insufficient_privilege then null; end;
  begin
    perform public.update_agent_login(plan_l, 'computers', null, 90);
    raise exception 'Computers given without computer access';
  exception when insufficient_privilege then null; end;
  perform public.update_agent_login(new_l, 'computers', array[mac_new], 90);
  perform public.update_agent_login(mac_l, 'plan', null, 90);
  reset role;
  if (select access from public.agent_logins where id = mac_l) <> 'plan' then raise exception 'Narrowing without computer access failed'; end if;

  -- Another account changes nothing; agents change nothing.
  perform set_config('request.jwt.claims', jsonb_build_object('sub', outsider, 'session_id', other_s, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  set local role authenticated;
  begin
    perform public.update_agent_login(read_l, 'plan', null, 90);
    raise exception 'Another account changed an agent';
  exception when no_data_found then null; end;
  reset role;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', account, 'session_id', read_s, 'client_id', read_c, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  set local role authenticated;
  begin
    perform public.update_agent_login(read_l, 'plan', null, 90);
    raise exception 'An agent gave itself more';
  exception when insufficient_privilege then null; end;
  begin
    update public.agent_logins set access = 'computers' where id = read_l;
    raise exception 'An agent wrote its own approval';
  exception when insufficient_privilege then null; end;
  reset role;
  if (select access from public.agent_logins where id = read_l) <> 'read' then raise exception 'The read-only agent''s access changed'; end if;
end $test$;
rollback;
