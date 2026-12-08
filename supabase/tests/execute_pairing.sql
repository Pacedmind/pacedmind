-- Execute pairing through the account: who reports a share, who asks, who answers, and who reads. Rolled back.
begin;
do $test$
declare
  account uuid := gen_random_uuid(); outsider uuid := gen_random_uuid();
  factor uuid := gen_random_uuid();
  mac_s uuid := gen_random_uuid(); pc_s uuid := gen_random_uuid(); third_s uuid := gen_random_uuid(); web_s uuid := gen_random_uuid();
  web2_s uuid := gen_random_uuid();
  mac uuid := gen_random_uuid(); pc uuid := gen_random_uuid(); third uuid := gen_random_uuid();
  agent uuid := gen_random_uuid(); client uuid := gen_random_uuid();
  now_s bigint := extract(epoch from now())::bigint;
  request uuid; second uuid; third_req uuid; phone_req uuid; n integer; i integer; r record; bad jsonb; yes boolean;
  mac_claims text; pc_claims text; pc_fresh text; third_claims text; web_fresh text; web2_fresh text; web2_claims text; agent_claims text;
  share jsonb := '{"port": 4790, "addresses": ["100.101.102.103", "192.168.1.20"]}';
  pairing text := repeat('A', 120);
  key text := repeat('k', 43);
begin
  insert into auth.users(instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', account, 'authenticated', 'authenticated', 'pair@example.invalid', '', now(), '{}', '{}', now(), now()),
           ('00000000-0000-0000-0000-000000000000', outsider, 'authenticated', 'authenticated', 'pair-other@example.invalid', '', now(), '{}', '{}', now(), now());
  insert into auth.mfa_factors(id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
    values(factor, account, 'Pair fixture', 'totp', 'verified', now() - interval '1 day', now(), 'x');
  insert into auth.sessions(id, user_id, created_at, updated_at, aal, factor_id)
    values (mac_s, account, now() - interval '1 hour', now(), 'aal2', factor), (pc_s, account, now() - interval '1 hour', now(), 'aal2', factor),
           (third_s, account, now() - interval '1 hour', now(), 'aal2', factor), (web_s, account, now() - interval '1 hour', now(), 'aal2', factor),
           (web2_s, account, now() - interval '1 hour', now(), 'aal2', factor);
  insert into public.devices(id, user_id, name, platform, auth_session_id)
    values (mac, account, 'Mac', 'macos', mac_s), (pc, account, 'PC', 'windows', pc_s), (third, account, 'Laptop', 'windows', third_s);
  insert into auth.oauth_clients(id, registration_type, redirect_uris, grant_types, client_name, client_type, token_endpoint_auth_method)
    values(client, 'dynamic', 'http://localhost:1/callback', 'authorization_code,refresh_token', 'Pair MCP', 'public', 'none');
  insert into auth.sessions(id, user_id, created_at, updated_at, aal, oauth_client_id) values(agent, account, now(), now(), 'aal1', client);
  insert into public.agent_logins(user_id, request_id, client_id, request_expires_at, session_id, claimed_at, mfa_approved)
    values(account, 'pair-consent', client, now() + interval '2 minutes', agent, now(), true);
  mac_claims := jsonb_build_object('sub', account, 'session_id', mac_s, 'role', 'authenticated', 'aal', 'aal2')::text;
  pc_claims := jsonb_build_object('sub', account, 'session_id', pc_s, 'role', 'authenticated', 'aal', 'aal2')::text;
  pc_fresh := (pc_claims::jsonb || jsonb_build_object('amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', now_s - 10))))::text;
  third_claims := jsonb_build_object('sub', account, 'session_id', third_s, 'role', 'authenticated', 'aal', 'aal2')::text;
  web_fresh := jsonb_build_object('sub', account, 'session_id', web_s, 'role', 'authenticated', 'aal', 'aal2',
    'amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', now_s - 10)))::text;
  web2_claims := jsonb_build_object('sub', account, 'session_id', web2_s, 'role', 'authenticated', 'aal', 'aal2')::text;
  web2_fresh := (web2_claims::jsonb || jsonb_build_object('amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', now_s - 10))))::text;
  agent_claims := jsonb_build_object('sub', account, 'session_id', agent, 'client_id', client, 'role', 'authenticated', 'aal', 'aal1')::text;

  set local role anon;
  begin
    perform 1 from public.execute_pair_requests;
    raise exception 'Anonymous read was allowed';
  exception when insufficient_privilege then null; end;
  reset role;

  -- Only the computer itself says where it shares its Execute, and only private addresses and a port.
  perform set_config('request.jwt.claims', pc_claims, true);
  set local role authenticated;
  begin
    insert into public.execute_pair_requests(device_id, public_key) values (mac, key);
    raise exception 'A computer that shares nothing was asked';
  exception when insufficient_privilege then null; end;
  begin
    update public.devices set execute_share = share where id = mac;
    raise exception 'Another computer reported the share';
  exception when insufficient_privilege then null; end;
  reset role;
  perform set_config('request.jwt.claims', mac_claims, true);
  set local role authenticated;
  foreach r in array array[
    row('{"port": 4790, "addresses": ["8.8.8.8"]}'::jsonb), row('{"port": 4790, "addresses": ["127.0.0.1"]}'::jsonb),
    row('{"port": 80, "addresses": ["10.0.0.2"]}'::jsonb), row('{"port": 4790, "addresses": []}'::jsonb),
    row('{"port": 4790, "addresses": ["10.0.0.2"], "token": "x"}'::jsonb), row('{"port": 4790, "addresses": ["10.0.0.256"]}'::jsonb),
    row('{"port": "4790", "addresses": ["10.0.0.2"]}'::jsonb), row('{"port": 4790, "addresses": ["100.128.0.1"]}'::jsonb),
    row('{"a": 1, "b": 2}'::jsonb), row('{"port": 4790, "other": ["10.0.0.2"]}'::jsonb)
  ] loop
    begin
      update public.devices set execute_share = (r.f1) where id = mac;
      raise exception 'Bad share accepted: %', r.f1;
    exception when check_violation then null; end;
  end loop;
  update public.devices set execute_share = share where id = mac;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'Own share report failed'; end if;
  reset role;

  -- Asking needs a fresh code while the computer asked wants one.
  perform set_config('request.jwt.claims', pc_claims, true);
  set local role authenticated;
  begin
    insert into public.execute_pair_requests(device_id, public_key) values (mac, key);
    raise exception 'Asked without a code';
  exception when insufficient_privilege then null; end;
  reset role;
  perform set_config('request.jwt.claims', pc_fresh, true);
  set local role authenticated;
  begin
    insert into public.execute_pair_requests(device_id, public_key) values (mac, 'not a key');
    raise exception 'A bad key was taken';
  exception when check_violation then null; end;
  insert into public.execute_pair_requests(device_id, public_key) values (mac, key) returning id into request;
  select * into r from public.execute_pair_requests where id = request;
  if r.from_device_id <> pc or not r.fresh_code or r.status <> 'pending' or r.sealed is not null
     or r.expires_at <> r.requested_at + interval '10 minutes' then
    raise exception 'Request defaults were not the database''s';
  end if;
  begin
    insert into public.execute_pair_requests(device_id, public_key) values (pc, key);
    raise exception 'A computer asked itself';
  exception when insufficient_privilege or check_violation then null; end;
  -- The asking computer can't answer its own request.
  begin
    update public.execute_pair_requests set status = 'sent', sealed = pairing where id = request;
    raise exception 'The asking computer sent the pairing';
  exception when insufficient_privilege then null; end;
  reset role;

  -- Neither a sign-in that isn't one of the two computers, an agent, nor a third computer reads it; agents don't ask.
  perform set_config('request.jwt.claims', web_fresh, true);
  set local role authenticated;
  select count(*) into n from public.execute_pair_requests;
  if n <> 0 then raise exception 'The web app read a computer''s request'; end if;
  reset role;
  perform set_config('request.jwt.claims', agent_claims, true);
  set local role authenticated;
  begin
    insert into public.execute_pair_requests(device_id, public_key) values (mac, key);
    raise exception 'An agent asked';
  exception when insufficient_privilege then null; end;
  select count(*) into n from public.execute_pair_requests;
  if n <> 0 then raise exception 'An agent read a request'; end if;
  begin
    update public.devices set execute_share = null where id = mac;
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'An agent changed the share'; end if;
  exception when insufficient_privilege then null; end;
  reset role;
  perform set_config('request.jwt.claims', third_claims, true);
  set local role authenticated;
  select count(*) into n from public.execute_pair_requests;
  if n <> 0 then raise exception 'A third computer read the request'; end if;
  update public.execute_pair_requests set status = 'refused' where id = request;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'A third computer answered'; end if;
  reset role;

  -- The computer asked answers once.
  perform set_config('request.jwt.claims', mac_claims, true);
  set local role authenticated;
  select count(*) into n from public.execute_pair_requests where id = request;
  if n <> 1 then raise exception 'The computer asked can''t see its request'; end if;
  begin
    update public.execute_pair_requests set public_key = repeat('z', 43) where id = request;
    raise exception 'The key was changed';
  exception when insufficient_privilege then null; end;
  begin
    update public.execute_pair_requests set status = 'sent' where id = request;
    raise exception 'Sent without the sealed pairing';
  exception when check_violation then null; end;
  update public.execute_pair_requests set status = 'sent', sealed = pairing where id = request;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'The computer asked couldn''t answer'; end if;
  begin
    update public.execute_pair_requests set status = 'refused' where id = request;
    raise exception 'Answered twice';
  exception when insufficient_privilege then null; end;
  reset role;

  -- The asking computer reads the answer, and can withdraw a request still waiting.
  perform set_config('request.jwt.claims', pc_fresh, true);
  set local role authenticated;
  if (select sealed from public.execute_pair_requests where id = request) is distinct from pairing then
    raise exception 'The asking computer can''t read the answer';
  end if;
  insert into public.execute_pair_requests(device_id, public_key) values (mac, key) returning id into second;
  begin
    update public.execute_pair_requests set status = 'refused' where id = second;
    raise exception 'The asking computer refused for the other';
  exception when insufficient_privilege then null; end;
  update public.execute_pair_requests set status = 'withdrawn' where id = second;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'Couldn''t withdraw'; end if;
  for i in 1..10 loop
    insert into public.execute_pair_requests(device_id, public_key) values (mac, key);
  end loop;
  begin
    insert into public.execute_pair_requests(device_id, public_key) values (mac, key);
    raise exception 'Unbounded requests';
  exception when program_limit_exceeded then null; end;
  reset role;

  -- A computer that takes requests without a code is asked without one, and the request says so.
  delete from public.execute_pair_requests where user_id = account and status = 'pending';
  update public.devices set remote_code = false where id = mac;
  perform set_config('request.jwt.claims', pc_claims, true);
  set local role authenticated;
  insert into public.execute_pair_requests(device_id, public_key) values (mac, key) returning id into second;
  if (select fresh_code from public.execute_pair_requests where id = second) then raise exception 'fresh_code was not the database''s'; end if;
  reset role;

  -- The phone app (a person's two-factor session that isn't a computer's) asks too: with a fresh code while the computer
  -- asked wants one, seeing only its own requests, and only withdrawing them. Its pairing brings no one into the network.
  delete from public.execute_pair_requests where user_id = account and status = 'pending';
  update public.devices set remote_code = true where id = mac;
  perform set_config('request.jwt.claims', web2_claims, true);
  set local role authenticated;
  begin
    insert into public.execute_pair_requests(device_id, public_key, from_name) values (mac, key, 'Pixel 8');
    raise exception 'The phone asked without a code';
  exception when insufficient_privilege then null; end;
  reset role;
  perform set_config('request.jwt.claims', web_fresh, true);
  set local role authenticated;
  insert into public.execute_pair_requests(device_id, public_key, from_name) values (mac, key, 'Pixel 8') returning id into phone_req;
  select * into r from public.execute_pair_requests where id = phone_req;
  if r.from_device_id is not null or r.from_session <> web_s or r.from_name <> 'Pixel 8' or not r.fresh_code or r.network
     or r.status <> 'pending' then
    raise exception 'The phone''s request defaults were not the database''s';
  end if;
  select count(*) into n from public.execute_pair_requests;
  if n <> 1 then raise exception 'The phone read requests not its own (%)', n; end if;
  begin
    insert into public.execute_pair_requests(device_id, public_key, from_name) values (mac, key, E'Pixel\n8');
    raise exception 'A name with a control character was taken';
  exception when check_violation then null; end;
  insert into public.execute_pair_requests(device_id, public_key) values (mac, key) returning id into second;
  if (select from_name from public.execute_pair_requests where id = second) <> 'Phone' then
    raise exception 'A phone without a name wasn''t called Phone';
  end if;
  begin
    update public.execute_pair_requests set status = 'sent', sealed = pairing where id = phone_req;
    raise exception 'The phone sent its own pairing';
  exception when insufficient_privilege then null; end;
  begin
    update public.execute_pair_requests set status = 'withdrawn', approved = true where id = second;
    raise exception 'The phone said it was allowed';
  exception when insufficient_privilege then null; end;
  update public.execute_pair_requests set status = 'withdrawn' where id = second;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'The phone couldn''t withdraw its request'; end if;
  reset role;
  -- Another sign-in of the same person doesn't see or withdraw it.
  perform set_config('request.jwt.claims', web2_fresh, true);
  set local role authenticated;
  select count(*) into n from public.execute_pair_requests where id = phone_req;
  if n <> 0 then raise exception 'Another sign-in read the phone''s request'; end if;
  update public.execute_pair_requests set status = 'withdrawn' where id = phone_req;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'Another sign-in withdrew the phone''s request'; end if;
  reset role;
  -- The computer asked sees it and answers it; the phone reads the answer.
  perform set_config('request.jwt.claims', mac_claims, true);
  set local role authenticated;
  select from_name into r from public.execute_pair_requests where id = phone_req;
  if r.from_name is distinct from 'Pixel 8' then raise exception 'The computer asked can''t see the phone''s request'; end if;
  update public.execute_pair_requests set status = 'sent', sealed = pairing, approved = true where id = phone_req;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'The computer asked couldn''t answer the phone'; end if;
  reset role;
  perform set_config('request.jwt.claims', web_fresh, true);
  set local role authenticated;
  if (select sealed from public.execute_pair_requests where id = phone_req) is distinct from pairing then
    raise exception 'The phone can''t read the answer';
  end if;
  select count(*) into n from public.execute_network;
  if n <> 2 then raise exception 'The phone''s pairing changed the network (%)', n; end if;
  reset role;

  -- The network: the pairing sent above came with a fresh code, so both computers are in it.
  delete from public.execute_pair_requests where user_id = account and status = 'pending';
  update public.devices set remote_code = true where id = mac;
  perform set_config('request.jwt.claims', mac_claims, true);
  set local role authenticated;
  select count(*) into n from public.execute_network where device_id in (mac, pc) and active;
  if n <> 2 then raise exception 'A pairing with a fresh code didn''t bring both computers into the network (%)', n; end if;
  select count(*) into n from public.execute_network where device_id = third;
  if n <> 0 then raise exception 'A computer that never paired is in the network'; end if;
  begin
    insert into public.execute_network(device_id) values (third);
    raise exception 'A computer was put into the network directly';
  exception when insufficient_privilege then null; end;
  begin
    update public.execute_network set joined_at = now() - interval '1 year' where device_id = mac;
    raise exception 'A network row''s other columns changed';
  exception when insufficient_privilege then null; end;
  update public.execute_network set active = false where device_id = pc;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'A computer stepped another out of the network'; end if;
  reset role;

  -- Within the network a computer asks without a code, and the request says so; outside it, not.
  perform set_config('request.jwt.claims', pc_claims, true);
  set local role authenticated;
  insert into public.execute_pair_requests(device_id, public_key) values (mac, key) returning id into second;
  select network, fresh_code into r from public.execute_pair_requests where id = second;
  if not r.network or r.fresh_code then raise exception 'A request within the network wasn''t marked so'; end if;
  update public.execute_pair_requests set status = 'withdrawn' where id = second;
  -- Stepping out: no more asking without a code, until it steps back in.
  update public.execute_network set active = false where device_id = pc;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'A computer couldn''t step out of the network'; end if;
  begin
    insert into public.execute_pair_requests(device_id, public_key) values (mac, key);
    raise exception 'A computer that stepped out asked without a code';
  exception when insufficient_privilege then null; end;
  update public.execute_network set active = true where device_id = pc;
  reset role;
  perform set_config('request.jwt.claims', third_claims, true);
  set local role authenticated;
  begin
    insert into public.execute_pair_requests(device_id, public_key) values (mac, key);
    raise exception 'A computer outside the network asked without a code';
  exception when insufficient_privilege then null; end;
  reset role;

  -- A pairing the computer sent by itself to a request without a code doesn't bring anyone in; one you allowed there does.
  update public.devices set remote_code = false where id = mac;
  perform set_config('request.jwt.claims', third_claims, true);
  set local role authenticated;
  insert into public.execute_pair_requests(device_id, public_key) values (mac, key) returning id into third_req;
  if (select network from public.execute_pair_requests where id = third_req) then raise exception 'Marked within the network from outside'; end if;
  reset role;
  perform set_config('request.jwt.claims', mac_claims, true);
  set local role authenticated;
  update public.execute_pair_requests set status = 'sent', sealed = pairing where id = third_req;
  select count(*) into n from public.execute_network where device_id = third;
  if n <> 0 then raise exception 'A pairing sent without a code or your answer joined the network'; end if;
  reset role;
  perform set_config('request.jwt.claims', third_claims, true);
  set local role authenticated;
  insert into public.execute_pair_requests(device_id, public_key) values (mac, key) returning id into third_req;
  begin
    update public.execute_pair_requests set status = 'withdrawn', approved = true where id = third_req;
    raise exception 'The computer asking said it was allowed';
  exception when insufficient_privilege then null; end;
  reset role;
  perform set_config('request.jwt.claims', mac_claims, true);
  set local role authenticated;
  update public.execute_pair_requests set status = 'sent', sealed = pairing, approved = true where id = third_req;
  select count(*) into n from public.execute_network where device_id = third and active;
  if n <> 1 then raise exception 'A pairing you allowed didn''t bring the computer into the network'; end if;
  select private.in_network(pc, third) into yes;
  if not yes then raise exception 'Two computers of the network aren''t in it together'; end if;
  reset role;

  -- A computer signed out is out of the network; an agent sees none of it.
  update public.devices set revoked_at = now() where id = third;
  perform set_config('request.jwt.claims', mac_claims, true);
  set local role authenticated;
  select private.in_network(pc, third) into yes;
  if yes then raise exception 'A computer signed out is still in the network'; end if;
  reset role;
  update public.devices set revoked_at = null where id = third;
  perform set_config('request.jwt.claims', agent_claims, true);
  set local role authenticated;
  select count(*) into n from public.execute_network;
  if n <> 0 then raise exception 'An agent read the network'; end if;
  reset role;
  update public.devices set remote_code = true where id = mac;

  -- Which areas a computer's threads are under: only that computer says, and only ids.
  perform set_config('request.jwt.claims', mac_claims, true);
  set local role authenticated;
  update public.devices set execute_links = jsonb_build_object('environment', 'env-mac_1', 'links', jsonb_build_array(
    jsonb_build_object('project', 'proj:1', 'area', gen_random_uuid(), 'planProject', null),
    jsonb_build_object('project', 'proj.2', 'area', gen_random_uuid(), 'planProject', gen_random_uuid()))) where id = mac;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'Own thread areas report failed'; end if;
  foreach bad in array array[
    '{"environment": "e", "links": [{"project": "p", "area": "not-a-uuid", "planProject": null}]}',
    '{"environment": "e"}', '{"environment": "e", "links": [], "x": 1}', '{"environment": "e w", "links": []}',
    '{"environment": "e", "links": [{"project": "p", "area": "6f1c0b8e-2d7a-4c1e-9b3f-0a1b2c3d4e5f", "folder": "/x"}]}',
    '{"environment": "e", "links": [{"project": "p", "area": "6f1c0b8e-2d7a-4c1e-9b3f-0a1b2c3d4e5f", "planProject": 7}]}',
    '{"a": 1, "b": 2}'
  ]::jsonb[] loop
    begin
      update public.devices set execute_links = bad where id = mac;
      raise exception 'Bad thread areas accepted: %', bad;
    exception when check_violation then null; end;
  end loop;
  begin
    update public.devices set execute_links = jsonb_build_object('environment', 'e', 'links',
      (select jsonb_agg(jsonb_build_object('project', 'p' || g, 'area', gen_random_uuid(), 'planProject', null)) from generate_series(1, 501) g))
      where id = mac;
    raise exception 'Unbounded thread areas accepted';
  exception when check_violation then null; end;
  reset role;
  perform set_config('request.jwt.claims', pc_claims, true);
  set local role authenticated;
  begin
    update public.devices set execute_links = null where id = mac;
    raise exception 'Another computer changed the thread areas';
  exception when insufficient_privilege then null; end;
  select count(*) into n from public.devices where id = mac and execute_links is not null;
  if n <> 1 then raise exception 'Another computer can''t read the thread areas'; end if;
  reset role;

  -- Nothing of another account.
  update auth.sessions set user_id = outsider where id = pc_s;
  perform set_config('request.jwt.claims', (pc_claims::jsonb || jsonb_build_object('sub', outsider))::text, true);
  set local role authenticated;
  select count(*) into n from public.execute_pair_requests;
  if n <> 0 then raise exception 'Cross-account request read'; end if;
  select count(*) into n from public.execute_network;
  if n <> 0 then raise exception 'Cross-account network read'; end if;
  reset role;
end $test$;
rollback;
