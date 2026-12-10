-- An explicit Execute account belongs to a single start request. The destination resolves the ID against its own accounts.
alter table public.launch_requests
  add column execute_account_id text
  check (execute_account_id is null or (
    kind = 'start' and requested_via <> 'agent' and surface is distinct from 'cloud'
    and char_length(execute_account_id) <= 64 and execute_account_id ~ '^[A-Za-z][A-Za-z0-9_-]*$'
  ));

grant insert (execute_account_id) on public.launch_requests to authenticated;
