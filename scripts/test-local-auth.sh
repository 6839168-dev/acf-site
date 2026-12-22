#!/usr/bin/env bash
# Run the existing real Auth/Edge regressions on a local CI stack.
set -euo pipefail
eval "$(supabase status -o env | grep -E '^(ANON_KEY|SERVICE_ROLE_KEY)=')"
export ACF_TEST_ANON_KEY="$ANON_KEY" ACF_TEST_SERVICE_KEY="$SERVICE_ROLE_KEY"
# Create the fixture with Auth itself so instance_id, identity and
# password metadata are initialized by GoTrue, not guessed in SQL.
export ACF_TEST_OWNER_ID="$(node --input-type=module <<'JS'
const internalEmail="acf-owner-integration".padEnd(64,"0").replace(/[^a-f0-9]/g,"a")+"@login.acf.invalid";
const response=await fetch("http://127.0.0.1:54321/auth/v1/admin/users",{
  method:"POST",headers:{apikey:process.env.ACF_TEST_SERVICE_KEY,Authorization:"Bearer "+process.env.ACF_TEST_SERVICE_KEY,"Content-Type":"application/json"},
  body:JSON.stringify({email:internalEmail,password:"AcfLocalTest-Old-2026!",email_confirm:true})
});
if(!response.ok)throw Error("Local Auth fixture creation failed: "+response.status+" "+await response.text());
const user=await response.json();
if(!/^[0-9a-f-]{36}$/i.test(user.id??""))throw Error("Missing local Auth fixture ID");
process.stdout.write(user.id);
JS
)"
test -n "$ACF_TEST_OWNER_ID"
# First-administrator bootstrap in the migrated schema:
# profile (non-admin) -> set is_admin with the sole-admin guard
# briefly disabled -> register system_owner. Binding first would
# make protect_system_owner reject the is_admin update, and a
# direct is_admin insert is rejected by guard_sole_admin_profile.
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -X -v ON_ERROR_STOP=1 -v owner_id="$ACF_TEST_OWNER_ID" <<'SQL'
insert into public.profiles(id,display_name) values (:'owner_id','Integration owner');
alter table public.profiles disable trigger guard_sole_admin_profile;
update public.profiles set is_admin=true where id=:'owner_id';
alter table public.profiles enable trigger guard_sole_admin_profile;
insert into acf_private.system_owner(user_id) values (:'owner_id');
SQL
node --input-type=module <<'JS'
const response=await fetch("http://127.0.0.1:54321/auth/v1/admin/users/"+process.env.ACF_TEST_OWNER_ID,{
  method:"PUT",headers:{apikey:process.env.ACF_TEST_SERVICE_KEY,Authorization:"Bearer "+process.env.ACF_TEST_SERVICE_KEY,"Content-Type":"application/json"},
  body:JSON.stringify({email:"acf-owner-integration@example.invalid",password:"AcfLocalTest-Old-2026!",email_confirm:true,app_metadata:{acf_auth_address:"acf-owner-integration@example.invalid",acf_account:"acf-owner-integration@example.invalid",acf_account_actor:process.env.ACF_TEST_OWNER_ID}})
});
if(!response.ok)throw Error("Local owner setup failed: "+response.status+" "+await response.text());
JS
# Both installation paths use the same Auth and Edge behavior checks.
supabase functions serve > /tmp/acf-owner-edge.log 2>&1 &
EDGE_PID=$!
trap 'kill "$EDGE_PID" 2>/dev/null || true' EXIT
for attempt in $(seq 1 60); do
  if curl -fsS -X OPTIONS -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ANON_KEY" http://127.0.0.1:54321/functions/v1/change-owner-email >/dev/null && curl -fsS -X OPTIONS -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ANON_KEY" http://127.0.0.1:54321/functions/v1/manage-employees >/dev/null; then break; fi
  if [ "$attempt" = 60 ]; then tail -60 /tmp/acf-owner-edge.log; exit 1; fi
  sleep 2
done
node tests/employee-auth-transaction.test.mjs
if ! node tests/owner-email-auth.test.mjs; then
  tail -60 /tmp/acf-owner-edge.log
  exit 1
fi
