-- Updating another computer through the account: who asks, with which code, who answers and finishes, who reads.
-- Rolled back.
begin;
do $test$
declare
  account uuid := gen_random_uuid(); outsider uuid := gen_random_uuid();
  factor uuid := gen_random_uuid();
  mac_s uuid := gen_random_uuid(); pc_s uuid := gen_random_uuid(); web_s uuid := gen_random_uuid();
  mac uuid := gen_random_uuid(); pc uuid := gen_random_uuid();
  agent uuid := gen_random_uuid(); client uuid := gen_random_uuid();
  now_s bigint := extract(epoch from now())::bigint;
  request uuid; second uuid; n integer; i integer; r record;
  mac_claims text; mac_fresh text; pc_claims text; pc_fresh text; web_fresh text; agent_claims text;
begin
  insert into auth.users(instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', account, 'authenticated', 'authenticated', 'update@example.invalid', '', now(), '{}', '{}', now(), now()),
           ('00000000-0000-0000-0000-000000000000', outsider, 'authenticated', 'authenticated', 'update-other@example.invalid', '', now(), '{}', '{}', now(), now());
  insert into auth.mfa_factors(id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
    values(factor, account, 'Update fixture', 'totp', 'verified', now() - interval '1 day', now(), 'x');
  insert into auth.sessions(id, user_id, created_at, updated_at, aal, factor_id)
    values (mac_s, account, now() - interval '1 hour', now(), 'aal2', factor), (pc_s, account, now() - interval '1 hour', now(), 'aal2', factor),
           (web_s, account, now() - interval '1 hour', now(), 'aal2', factor);
  insert into public.devices(id, user_id, name, platform, auth_session_id)
    values (mac, account, 'Mac', 'macos', mac_s), (pc, account, 'PC', 'windows', pc_s);
  insert into auth.oauth_clients(id, registration_type, redirect_uris, grant_types, client_name, client_type, token_endpoint_auth_method)
    values(client, 'dynamic', 'http://localhost:1/callback', 'authorization_code,refresh_token', 'Update MCP', 'public', 'none');
  insert into auth.sessions(id, user_id, created_at, updated_at, aal, oauth_client_id) values(agent, account, now(), now(), 'aal1', client);
  insert into public.agent_logins(user_id, request_id, client_id, request_expires_at, session_id, claimed_at, mfa_approved)
    values(account, 'update-consent', client, now() + interval '2 minutes', agent, now(), true);
  mac_claims := jsonb_build_object('sub', account, 'session_id', mac_s, 'role', 'authenticated', 'aal', 'aal2')::text;
  mac_fresh := (mac_claims::jsonb || jsonb_build_object('amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', now_s - 10))))::text;
  pc_claims := jsonb_build_object('sub', account, 'session_id', pc_s, 'role', 'authenticated', 'aal', 'aal2')::text;
  pc_fresh := (pc_claims::jsonb || jsonb_build_object('amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', now_s - 10))))::text;
  web_fresh := jsonb_build_object('sub', account, 'session_id', web_s, 'role', 'authenticated', 'aal', 'aal2',
    'amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', now_s - 10)))::text;
  agent_claims := jsonb_build_object('sub', account, 'session_id', agent, 'client_id', client, 'role', 'authenticated', 'aal', 'aal1')::text;

  set local role anon;
  begin
    perform 1 from public.update_requests;
    raise exception 'Anonymous read was allowed';
  exception when insufficient_privilege then null; end;
  reset role;

  -- Asking needs a fresh code while the computer asked wants one (the default).
  perform set_config('request.jwt.claims', mac_claims, true);
  set local role authenticated;
  begin
    insert into public.update_requests(device_id) values (pc);
    raise exception 'Asked without a code';
  exception when insufficient_privilege then null; end;
  reset role;

  -- With one, the database sets who asks, the code it came with and the times; nobody else sets them.
  perform set_config('request.jwt.claims', mac_fresh, true);
  set local role authenticated;
  begin
    insert into public.update_requests(device_id, from_device_id, fresh_code) values (pc, pc, true);
    raise exception 'The caller set who asked';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.update_requests(device_id, status) values (pc, 'done');
    raise exception 'The caller set the status';
  exception when insufficient_privilege then null; end;
  insert into public.update_requests(device_id) values (pc) returning id into request;
  select * into r from public.update_requests where id = request;
  if r.from_device_id <> mac or not r.fresh_code or r.status <> 'pending' or r.note is not null or r.build_commit is not null
     or r.expires_at <> r.requested_at + interval '10 minutes' then
    raise exception 'Request defaults were not the database''s';
  end if;
  begin
    insert into public.update_requests(device_id) values (mac);
    raise exception 'A computer asked itself';
  exception when insufficient_privilege then null; end;
  -- One open request per computer.
  begin
    insert into public.update_requests(device_id) values (pc);
    raise exception 'Two open requests for one computer';
  exception when program_limit_exceeded then null; end;
  -- The asking computer can't start, refuse or finish it.
  foreach r in array array[row('updating'::text), row('refused'::text), row('done'::text), row('expired'::text)] loop
    begin
      update public.update_requests set status = r.f1 where id = request;
      raise exception 'The asking computer set %', r.f1;
    exception when insufficient_privilege then null; end;
  end loop;
  reset role;

  -- An agent neither asks nor reads, even signed in for this account.
  perform set_config('request.jwt.claims', agent_claims, true);
  set local role authenticated;
  begin
    insert into public.update_requests(device_id) values (pc);
    raise exception 'An agent asked';
  exception when insufficient_privilege then null; end;
  select count(*) into n from public.update_requests;
  if n <> 0 then raise exception 'An agent read a request'; end if;
  reset role;

  -- The computer asked starts it once, then says once how it went.
  perform set_config('request.jwt.claims', pc_claims, true);
  set local role authenticated;
  select count(*) into n from public.update_requests where id = request;
  if n <> 1 then raise exception 'The computer asked can''t see its request'; end if;
  begin
    update public.update_requests set status = 'done' where id = request;
    raise exception 'Finished before it started';
  exception when insufficient_privilege then null; end;
  begin
    update public.update_requests set status = 'updating', build_commit = 'not a commit' where id = request;
    raise exception 'A bad commit was taken';
  exception when check_violation then null; end;
  update public.update_requests set status = 'updating', note = 'Pulled 3 commits' where id = request;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'The computer asked couldn''t start it'; end if;
  if (select decided_at from public.update_requests where id = request) is null then raise exception 'No decided_at'; end if;
  begin
    update public.update_requests set status = 'refused' where id = request;
    raise exception 'Refused after it started';
  exception when insufficient_privilege then null; end;
  update public.update_requests set status = 'done', build_commit = '1a2b3c4', note = 'Updated' where id = request;
  select * into r from public.update_requests where id = request;
  if r.status <> 'done' or r.build_commit <> '1a2b3c4' or r.finished_at is null then raise exception 'Finishing failed'; end if;
  begin
    update public.update_requests set status = 'failed' where id = request;
    raise exception 'Finished twice';
  exception when insufficient_privilege then null; end;
  reset role;

  -- A web session with a fresh code asks too (from no computer), and can withdraw while it waits, not afterwards.
  perform set_config('request.jwt.claims', web_fresh, true);
  set local role authenticated;
  insert into public.update_requests(device_id) values (pc) returning id into second;
  if (select from_device_id from public.update_requests where id = second) is not null then raise exception 'The web app named a computer'; end if;
  update public.update_requests set status = 'withdrawn', note = 'x' where id = second;
  select * into r from public.update_requests where id = second;
  if r.status <> 'withdrawn' or r.note is not null then raise exception 'Withdrawing failed'; end if;
  begin
    update public.update_requests set status = 'pending' where id = second;
    raise exception 'Withdrawn request reopened';
  exception when insufficient_privilege then null; end;
  reset role;
  -- At most ten waiting in the account.
  for i in 1..10 loop
    insert into public.devices(user_id, name, platform) values (account, 'Spare ' || i, 'windows') returning id into second;
  end loop;
  reset role;
  perform set_config('request.jwt.claims', web_fresh, true);
  set local role authenticated;
  for r in select d.id from public.devices d where d.user_id = account and d.name like 'Spare %' loop
    begin
      insert into public.update_requests(device_id) values (r.id);
    exception when program_limit_exceeded then
      select count(*) into n from public.update_requests where status = 'pending';
      if n <> 10 then raise exception 'Limit hit at % waiting', n; end if;
    end;
  end loop;
  select count(*) into n from public.update_requests where status = 'pending';
  if n <> 10 then raise exception 'Unbounded requests (% waiting)', n; end if;
  reset role;

  -- A computer that takes requests without a code is asked without one, and the request says so.
  delete from public.update_requests where user_id = account and status = 'pending';
  update public.devices set remote_code = false where id = pc;
  perform set_config('request.jwt.claims', mac_claims, true);
  set local role authenticated;
  insert into public.update_requests(device_id) values (pc) returning id into second;
  if (select fresh_code from public.update_requests where id = second) then raise exception 'fresh_code was not the database''s'; end if;
  reset role;

  -- Nothing of another account.
  update auth.sessions set user_id = outsider where id = mac_s;
  perform set_config('request.jwt.claims', (mac_fresh::jsonb || jsonb_build_object('sub', outsider))::text, true);
  set local role authenticated;
  select count(*) into n from public.update_requests;
  if n <> 0 then raise exception 'Cross-account request read'; end if;
  begin
    insert into public.update_requests(device_id) values (pc);
    raise exception 'Asked another account''s computer';
  exception when insufficient_privilege or foreign_key_violation or check_violation then null; end;
  reset role;
end $test$;
rollback;
