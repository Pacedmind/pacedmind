-- Notes: the account's own, sorted only into what it may reference, linked only to its tasks; agents' notes say so,
-- a read-only agent only reads, and leaving a workspace clears a note's place in it. Rolled back.
begin;
do $test$
declare
  account uuid := gen_random_uuid(); outsider uuid := gen_random_uuid();
  human uuid := gen_random_uuid(); other_human uuid := gen_random_uuid();
  plan_c uuid := gen_random_uuid(); read_c uuid := gen_random_uuid(); plan_s uuid := gen_random_uuid(); read_s uuid := gen_random_uuid();
  area uuid; project uuid; foreign_project uuid; foreign_area uuid; task bigint; foreign_task bigint;
  note bigint; sorted bigint; agent_note bigint; foreign_note bigint; shared_note bigint;
  ws uuid; shared_area uuid; shared_project uuid; shared_task bigint;
  n integer; version_before bigint;
  claims text; other_claims text;
begin
  insert into auth.users(instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', account, 'authenticated', 'authenticated', 'notes@example.invalid', '', now(), '{}', '{}', now(), now()),
           ('00000000-0000-0000-0000-000000000000', outsider, 'authenticated', 'authenticated', 'notes-other@example.invalid', '', now(), '{}', '{}', now(), now());
  insert into auth.sessions(id, user_id, created_at, updated_at, aal)
    values (human, account, now(), now(), 'aal1'), (other_human, outsider, now(), now(), 'aal1');
  claims := jsonb_build_object('sub', account, 'session_id', human, 'role', 'authenticated', 'aal', 'aal1')::text;
  other_claims := jsonb_build_object('sub', outsider, 'session_id', other_human, 'role', 'authenticated', 'aal', 'aal1')::text;
  select id into area from public.areas where user_id = account limit 1;
  select id into foreign_area from public.areas where user_id = outsider limit 1;
  insert into public.projects(user_id, area_id, name) values (account, area, 'Website') returning id into project;
  insert into public.projects(user_id, area_id, name) values (outsider, foreign_area, 'Private') returning id into foreign_project;
  insert into public.tasks(user_id, project_id, area_id, key, title, created_at, updated_at)
    values (account, project, area, '', 'From a note', '2026-12-17T10:00:00', '2026-12-17T10:00:00') returning id into task;
  insert into public.tasks(user_id, project_id, area_id, key, title, created_at, updated_at)
    values (outsider, foreign_project, foreign_area, '', 'Theirs', '2026-12-17T10:00:00', '2026-12-17T10:00:00') returning id into foreign_task;
  insert into public.notes(user_id, body, created_at, updated_at)
    values (outsider, 'Their own thought', '2026-12-17T10:00:00', '2026-12-17T10:00:00') returning id into foreign_note;

  -- The account's own notes: Markdown with line breaks, sorted into its own project, linked to its own task.
  perform set_config('request.jwt.claims', claims, true);
  set local role authenticated;
  select version into version_before from public.user_state where user_id = account;
  insert into public.notes(body, source, created_at, updated_at)
    values (E'# Launch\n\n- [ ] Write the page\n- [ ] Ask Anna', 'voice', '2026-12-17T10:00:00', '2026-12-17T10:00:00') returning id into note;
  insert into public.notes(body, area_id, project_id, created_at, updated_at)
    values ('Pricing idea', area, project, '2026-12-17T10:01:00', '2026-12-17T10:01:00') returning id into sorted;
  if (select count(*) from public.notes) <> 2 then raise exception 'The account doesn''t see exactly its two notes'; end if;
  if (select source from public.notes where id = note) <> 'voice' then raise exception 'A person''s voice note lost its source'; end if;
  if (select version from public.user_state where user_id = account) is not distinct from version_before then
    raise exception 'A new note didn''t move the account''s version';
  end if;
  insert into public.note_tasks(note_id, task_id) values (note, task);
  if (select count(*) from public.note_tasks where note_id = note) <> 1 then raise exception 'The note''s task isn''t linked'; end if;

  begin
    insert into public.notes(body, created_at, updated_at) values (repeat('x', 20001), '2026-12-17T10:00:00', '2026-12-17T10:00:00');
    raise exception 'A note over 20000 characters saved';
  exception when check_violation then null; end;
  begin
    insert into public.notes(body, created_at, updated_at) values ('', '2026-12-17T10:00:00', '2026-12-17T10:00:00');
    raise exception 'An empty note saved';
  exception when check_violation then null; end;
  begin
    insert into public.notes(user_id, body, created_at, updated_at) values (outsider, 'Planted', '2026-12-17T10:00:00', '2026-12-17T10:00:00');
    raise exception 'A note written into another account';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.notes(body, project_id, created_at, updated_at) values ('Aimed elsewhere', foreign_project, '2026-12-17T10:00:00', '2026-12-17T10:00:00');
    raise exception 'A note sorted into another account''s project';
  exception when foreign_key_violation then null; end;
  begin
    update public.notes set area_id = foreign_area where id = note;
    raise exception 'A note moved into another account''s area';
  exception when foreign_key_violation then null; end;
  begin
    insert into public.note_tasks(note_id, task_id) values (note, foreign_task);
    raise exception 'A note linked to another account''s task';
  exception when foreign_key_violation then null; end;
  begin
    insert into public.note_tasks(note_id, task_id) values (foreign_note, task);
    raise exception 'A link added under another account''s note';
  exception when foreign_key_violation or insufficient_privilege then null; end;
  begin
    update public.notes set source = 'typed' where id = note;
    raise exception 'A note''s source changed';
  exception when insufficient_privilege then null; end;
  begin
    update public.notes set created_at = '2020-01-01T00:00:00' where id = note;
    raise exception 'A note''s first date changed';
  exception when insufficient_privilege then null; end;
  reset role;

  -- Another account, and nobody at all, see and change none of them.
  perform set_config('request.jwt.claims', other_claims, true);
  set local role authenticated;
  if (select count(*) from public.notes) <> 1 then raise exception 'Another account sees notes that aren''t its own'; end if;
  if (select count(*) from public.note_tasks) <> 0 then raise exception 'Another account sees a note''s tasks'; end if;
  update public.notes set body = 'Changed' where id = note;
  delete from public.notes where id = note;
  delete from public.note_tasks where note_id = note;
  reset role;
  if (select body from public.notes where id = note) not like '# Launch%' or (select count(*) from public.note_tasks where note_id = note) <> 1 then
    raise exception 'Another account changed or removed a note';
  end if;
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  set local role anon;
  begin
    select count(*) into n from public.notes;
    if n <> 0 then raise exception 'Anon sees notes'; end if;
  exception when insufficient_privilege then null; end;
  reset role;

  -- An approved agent's note says it's an agent's, whatever it claims; a read-only one only reads.
  insert into auth.oauth_clients(id, registration_type, redirect_uris, grant_types, client_name, client_type, token_endpoint_auth_method)
    values (plan_c, 'dynamic', 'http://localhost:1/callback', 'authorization_code,refresh_token', 'Planner', 'public', 'none'),
           (read_c, 'dynamic', 'http://localhost:1/callback', 'authorization_code,refresh_token', 'Reader', 'public', 'none');
  insert into auth.sessions(id, user_id, created_at, updated_at, aal, oauth_client_id)
    values (plan_s, account, now(), now(), 'aal1', plan_c), (read_s, account, now(), now(), 'aal1', read_c);
  insert into public.agent_logins(user_id, request_id, client_id, client_name, request_expires_at, session_id, claimed_at, mfa_approved, access)
    values (account, 'notes-plan', plan_c, 'Planner', now(), plan_s, now(), false, 'plan'),
           (account, 'notes-read', read_c, 'Reader', now(), read_s, now(), false, 'read');
  perform set_config('request.jwt.claims', jsonb_build_object('sub', account, 'session_id', plan_s, 'client_id', plan_c, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  set local role authenticated;
  if (select count(*) from public.notes) <> 2 then raise exception 'An approved agent doesn''t read the notes'; end if;
  insert into public.notes(body, source, created_at, updated_at)
    values ('Follow up with the printer', 'typed', '2026-12-17T11:00:00', '2026-12-17T11:00:00') returning id into agent_note;
  if (select source from public.notes where id = agent_note) <> 'agent' then raise exception 'An agent''s note passed as the person''s'; end if;
  update public.notes set body = 'Pricing idea, three tiers' where id = sorted;
  reset role;
  if (select source from public.notes where id = sorted) <> 'typed' then raise exception 'An agent''s edit took the note over'; end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', account, 'session_id', read_s, 'client_id', read_c, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  set local role authenticated;
  if (select count(*) from public.notes) <> 3 then raise exception 'A read-only agent doesn''t read the notes'; end if;
  begin
    insert into public.notes(body, created_at, updated_at) values ('Not allowed', '2026-12-17T11:00:00', '2026-12-17T11:00:00');
    raise exception 'A read-only agent added a note';
  exception when sqlstate 'PT403' then null; end;
  begin
    delete from public.notes where id = note;
    raise exception 'A read-only agent deleted a note';
  exception when sqlstate 'PT403' then null; end;
  begin
    delete from public.note_tasks where note_id = note;
    raise exception 'A read-only agent unlinked a task';
  exception when sqlstate 'PT403' then null; end;
  reset role;

  -- A note outlives its project and its task: it's not sorted any more, and the link goes.
  perform set_config('request.jwt.claims', claims, true);
  set local role authenticated;
  delete from public.tasks where id = task;
  delete from public.projects where id = project;
  if (select count(*) from public.note_tasks where note_id = note) <> 0 then raise exception 'A deleted task kept its link'; end if;
  if (select project_id from public.notes where id = sorted) is not null then raise exception 'A deleted project kept its note'; end if;
  if (select count(*) from public.notes) <> 3 then raise exception 'Deleting a project or a task deleted a note'; end if;
  delete from public.notes where id = agent_note;
  if (select count(*) from public.notes) <> 2 then raise exception 'The account couldn''t delete its note'; end if;

  -- A workspace: a member sorts a note into its project and links its task; leaving clears both, the note stays.
  ws := public.create_workspace('Notes team');
  insert into public.areas(name, key, color, workspace_id) values ('Shared', 'SHN', '#6A8DC3', ws) returning id into shared_area;
  insert into public.projects(area_id, name) values (shared_area, 'Team site') returning id into shared_project;
  insert into public.tasks(project_id, area_id, key, title, created_at, updated_at)
    values (shared_project, shared_area, '', 'Shared work', '2026-12-17T12:00:00', '2026-12-17T12:00:00') returning id into shared_task;
  reset role;
  begin
    perform set_config('request.jwt.claims', other_claims, true);
    set local role authenticated;
    insert into public.notes(body, project_id, created_at, updated_at) values ('Not a member yet', shared_project, '2026-12-17T12:00:00', '2026-12-17T12:00:00');
    raise exception 'A note sorted into a workspace by someone outside it';
  exception when foreign_key_violation then reset role; end;
  insert into public.workspace_members(workspace_id, user_id, role, name, email, joined_via)
    values (ws, outsider, 'member', 'Other', 'notes-other@example.invalid', 'invite');
  perform set_config('request.jwt.claims', other_claims, true);
  set local role authenticated;
  insert into public.notes(body, area_id, project_id, created_at, updated_at)
    values ('For the team site', shared_area, shared_project, '2026-12-17T12:01:00', '2026-12-17T12:01:00') returning id into shared_note;
  insert into public.note_tasks(note_id, task_id) values (shared_note, shared_task);
  reset role;
  perform set_config('request.jwt.claims', claims, true);
  set local role authenticated;
  if (select count(*) from public.notes where id = shared_note) <> 0 then raise exception 'A teammate''s note shows in the workspace'; end if;
  reset role;
  delete from public.workspace_members where workspace_id = ws and user_id = outsider;
  if (select count(*) from public.notes where id = shared_note and project_id is null and area_id is null) <> 1 then
    raise exception 'Leaving a workspace kept a note''s place in it';
  end if;
  if (select count(*) from public.note_tasks where note_id = shared_note) <> 0 then raise exception 'Leaving a workspace kept a note''s link to its task'; end if;

  -- At most 2000.
  perform set_config('request.jwt.claims', claims, true);
  set local role authenticated;
  insert into public.notes(body, created_at, updated_at)
    select 'Filler ' || i, '2026-12-17T13:00:00', '2026-12-17T13:00:00' from generate_series(1, 1998) i;
  begin
    insert into public.notes(body, created_at, updated_at) values ('One too many', '2026-12-17T13:00:00', '2026-12-17T13:00:00');
    raise exception 'A 2001st note saved';
  exception when check_violation then null; end;
  reset role;
end $test$;
rollback;
