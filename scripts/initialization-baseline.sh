#!/usr/bin/env bash
# Generate and install a candidate from the isolated GitHub Actions DB only.
# This is NOT a production migration; no linked project or remote URL is used.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true ]] || { echo 'Baseline rehearsal is CI-only' >&2; exit 1; }
mapfile -t containers < <(docker ps --format '{{.Names}}' | grep '^supabase_db_' || true)
[[ ${#containers[@]} == 1 ]] || { echo 'Expected exactly one local Supabase database container' >&2; exit 1; }
db=${containers[0]}
candidate=/tmp/acf-baseline-candidate.sql
db_psql() {
  docker exec -i -e PGPASSWORD=postgres "$db" psql -h 127.0.0.1 -U postgres -d postgres -X -qAt -v ON_ERROR_STOP=1 "$@"
}
db_dump() {
  docker exec -e PGPASSWORD=postgres "$db" pg_dump -h 127.0.0.1 -U postgres -d postgres "$@"
}

case ${1:-} in
  generate)
    # The inventory asserts empty Auth/profiles/owner and the two seed rows.
    # Refuse to omit a future ACF cron job; a deliberate seed rule is needed.
    db_psql -f - < supabase/tests/current/initialization-inventory.sql >/dev/null
    [[ $(db_psql -c "select count(*) from cron.job where jobname like 'acf-%'") == 0 ]] || {
      echo 'ACF cron seed must be handled explicitly before creating a baseline' >&2; exit 1;
    }
    {
      printf '%s\n' '-- ACF isolated initialization candidate; never apply to an existing database.' \
        '-- Generated from the verified full migration chain. No user or business data.' \
        'CREATE EXTENSION IF NOT EXISTS pg_cron;'
      # Preserve object ownership and explicit object grants. The blank stack
      # already provisions public and its platform-role default privileges.
      # postgres cannot ALTER DEFAULT PRIVILEGES on behalf of those roles;
      # keep postgres/default ACLs in ACF private, and compare ALL public
      # default ACLs against the original inventory after restore.
      db_dump --schema-only --schema=public --schema=acf_private | \
        sed -e 's/^CREATE SCHEMA public;$/CREATE SCHEMA IF NOT EXISTS public;/' \
            -e '/^ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public /b' \
            -e '/^ALTER DEFAULT PRIVILEGES FOR ROLE .* IN SCHEMA public /d'
      # Reconcile API object grants explicitly. The pristine platform's default
      # ACLs may otherwise add permissions during CREATE even when the dump
      # describes the correct source ACL. All changes remain transactional.
      db_psql -f - < scripts/baseline-public-acl.sql
      # Schema-selected dumps do not include triggers on auth.users. Capture
      # only external triggers implemented by an ACF routine, plus their state.
      db_psql <<'SQL'
set search_path = pg_catalog;
select pg_get_triggerdef(t.oid,false)||';'
from pg_trigger t join pg_class c on c.oid=t.tgrelid
join pg_namespace n on n.oid=c.relnamespace
join pg_proc p on p.oid=t.tgfoid join pg_namespace f on f.oid=p.pronamespace
where not t.tgisinternal and n.nspname not in ('public','acf_private')
  and f.nspname in ('public','acf_private')
order by n.nspname,c.relname,t.tgname;
select format('ALTER TABLE %I.%I %s TRIGGER %I;',n.nspname,c.relname,
  case t.tgenabled when 'D' then 'DISABLE' when 'R' then 'ENABLE REPLICA' when 'A' then 'ENABLE ALWAYS' end,t.tgname)
from pg_trigger t join pg_class c on c.oid=t.tgrelid
join pg_namespace n on n.oid=c.relnamespace
join pg_proc p on p.oid=t.tgfoid join pg_namespace f on f.oid=p.pronamespace
where not t.tgisinternal and n.nspname not in ('public','acf_private')
  and f.nspname in ('public','acf_private') and t.tgenabled<>'O'
order by n.nspname,c.relname,t.tgname;
SQL
      # Only the validated default settings row is exported. A new random
      # generation is created by the restored column default, never copied.
      db_dump --data-only --column-inserts --table=public.system_settings
      printf '%s\n' 'INSERT INTO acf_private.report_system_state(singleton) VALUES (true);'
    } > "$candidate"
    test -s "$candidate"
    # Record the actual tool versions, without connection strings or keys.
    db_psql -c "show server_version" > /tmp/acf-baseline-postgres-version.txt
    docker exec "$db" pg_dump --version > /tmp/acf-baseline-pg-dump-version.txt
    supabase --version > /tmp/acf-baseline-supabase-version.txt
    (cd /tmp && sha256sum acf-baseline-candidate.sql > acf-baseline-candidate.sha256)
    echo "Historical migration lines: $(cat supabase/migrations/*.sql | wc -l)"
    echo "Baseline candidate lines: $(wc -l < "$candidate")"
    ;;
  restore)
    # Double-check this is a pristine local stack and never overwrite ACF.
    [[ $(db_psql -c "select to_regclass('public.profiles') is null and to_regnamespace('acf_private') is null and not exists(select 1 from auth.users)") == t ]] || {
      echo 'Baseline target is not a blank local database' >&2; exit 1;
    }
    (cd /tmp && sha256sum -c acf-baseline-candidate.sha256)
    if ! db_psql --single-transaction -f - < "$candidate"; then
      echo 'Candidate default privilege declarations (diagnostics):' >&2
      grep '^ALTER DEFAULT PRIVILEGES' "$candidate" >&2 || true
      exit 1
    fi
    ;;
  *) echo 'Usage: initialization-baseline.sh generate|restore' >&2; exit 2 ;;
esac
