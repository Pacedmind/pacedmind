-- An area's computer (Execute's default for its threads) and the folders a computer says are its homes for areas.
-- Rolled back.
begin;
do $test$
declare
  account uuid := gen_random_uuid(); outsider uuid := gen_random_uuid();
  s_account uuid := gen_random_uuid(); s_outsider uuid := gen_random_uuid();
  mac uuid := gen_random_uuid(); pc uuid := gen_random_uuid(); theirs uuid := gen_random_uuid();
  factor uuid := gen_random_uuid(); other_factor uuid := gen_random_uuid();
  area uuid; shared_area uuid; ws uuid; v uuid; n integer; bad jsonb;
  claims text; outsider_claims text;
begin
  insert into auth.users(instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', account, 'authenticated', 'authenticated', 'area-computer@example.invalid', '', now(), '{}', '{}', now(), now()),
           ('00000000-0000-0000-0000-000000000000', outsider, 'authenticated', 'authenticated', 'area-computer-other@example.invalid', '', now(), '{}', '{}', now(), now());
  insert into auth.mfa_factors(id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
    values (factor, account, 'Area fixture', 'totp', 'verified', now() - interval '1 day', now(), 'x'),
           (other_factor, outsider, 'Area fixture', 'totp', 'verified', now() - interval '1 day', now(), 'x');
  insert into auth.sessions(id, user_id, created_at, updated_at, aal, factor_id)
    values (s_account, account, now() - interval '1 hour', now(), 'aal2', factor),
           (s_outsider, outsider, now() - interval '1 hour', now(), 'aal2', other_factor);
  insert into public.devices(id, user_id, name, platform, auth_session_id)
    values (mac, account, 'Mac', 'macos', s_account), (pc, account, 'PC', 'windows', null), (theirs, outsider, 'Theirs', 'linux', s_outsider);
  select id into area from public.areas where user_id = account and key = 'WRK';
  select id into shared_area from public.areas where user_id = account and key <> 'WRK' order by sort limit 1;
  claims := jsonb_build_object('sub', account, 'session_id', s_account, 'role', 'authenticated', 'aal', 'aal2')::text;
  outsider_claims := jsonb_build_object('sub', outsider, 'session_id', s_outsider, 'role', 'authenticated', 'aal', 'aal2')::text;

  /* ---------- the area's computer ---------- */

  perform set_config('request.jwt.claims', claims, true);
  set local role authenticated;
  update public.areas set device_id = pc where id = area;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'The area''s computer could not be set'; end if;
  select device_id into v from public.areas where id = area;
  if v is distinct from pc then raise exception 'The area''s computer was not saved'; end if;
  -- Another account's computer can't be one.
  begin
    update public.areas set device_id = theirs where id = area;
    raise exception 'An area named another account''s computer';
  exception when foreign_key_violation then null; end;
  reset role;

  -- A computer that leaves the account leaves its areas without one.
  delete from public.devices where id = pc;
  select device_id into v from public.areas where id = area;
  if v is not null then raise exception 'A deleted computer stayed an area''s computer'; end if;

  -- A team workspace's area names no computer: computers are personal.
  perform set_config('request.jwt.claims', claims, true);
  set local role authenticated;
  update public.areas set device_id = mac where id = shared_area;
  ws := public.create_workspace('Area computer team');
  perform public.share_area(shared_area, ws);
  select device_id into v from public.areas where id = shared_area;
  if v is not null then raise exception 'A shared area kept its computer'; end if;
  update public.areas set device_id = mac where id = shared_area;
  select device_id into v from public.areas where id = shared_area;
  if v is not null then raise exception 'A shared area took a computer'; end if;
  reset role;

  -- Another account sees none of it.
  perform set_config('request.jwt.claims', outsider_claims, true);
  set local role authenticated;
  update public.areas set device_id = null where id = area;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'Another account changed an area''s computer'; end if;
  reset role;

  /* ---------- a computer's homes for areas ---------- */

  perform set_config('request.jwt.claims', claims, true);
  set local role authenticated;
  -- The older shape (links alone) still goes, and so do homes next to it.
  update public.devices set execute_links = jsonb_build_object('environment', 'env-mac', 'links', '[]'::jsonb) where id = mac;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'Links alone were refused'; end if;
  update public.devices set execute_links = jsonb_build_object('environment', 'env-mac', 'links', '[]'::jsonb, 'homes', jsonb_build_array(
    jsonb_build_object('project', 'proj-1', 'area', area, 'planProject', null),
    jsonb_build_object('project', 'proj-2', 'area', area, 'planProject', gen_random_uuid()))) where id = mac;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'Homes were refused'; end if;
  foreach bad in array array[
    '{"environment": "e", "links": [], "homes": [{"project": "p", "area": "not-a-uuid", "planProject": null}]}',
    '{"environment": "e", "links": [], "homes": [{"project": "p", "area": "6f1c0b8e-2d7a-4c1e-9b3f-0a1b2c3d4e5f", "folder": "/Users/me/work"}]}',
    '{"environment": "e", "links": [], "homes": {"project": "p"}}',
    '{"environment": "e", "homes": []}',
    '{"environment": "e", "links": [], "homes": [], "x": 1}'
  ]::jsonb[] loop
    begin
      update public.devices set execute_links = bad where id = mac;
      raise exception 'Bad homes accepted: %', bad;
    exception when check_violation then null; end;
  end loop;
  begin
    update public.devices set execute_links = jsonb_build_object('environment', 'e', 'links', '[]'::jsonb, 'homes',
      (select jsonb_agg(jsonb_build_object('project', 'p' || g, 'area', gen_random_uuid(), 'planProject', null)) from generate_series(1, 501) g))
      where id = mac;
    raise exception 'Unbounded homes accepted';
  exception when check_violation then null; end;
  reset role;
end $test$;
rollback;
