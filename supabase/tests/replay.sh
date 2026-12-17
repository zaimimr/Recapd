set -euo pipefail
cd "$(dirname "$0")/../.."
{
  printf 'begin;\n'
  sed -n '1,$p' supabase/tests/platform.sql
  for migration in supabase/migrations/*.sql; do
    sed -E '/^(CREATE EXTENSION|create extension) .*pg_(net|cron);/d' "$migration"
    printf '\n'
  done
  sed -n '1,$p' supabase/tests/media-insert.sql supabase/tests/media-object-size.sql supabase/tests/invite-telemetry.sql supabase/tests/create-event.sql supabase/tests/admission.sql supabase/tests/join-code-budget.sql supabase/tests/removed-guests.sql supabase/tests/event-pass.sql supabase/tests/event-pass-refund.sql supabase/tests/recover-profile.sql supabase/tests/subscription-sync.sql supabase/tests/leave-event.sql supabase/tests/cron-destinations.sql
  printf 'rollback;\n'
} | psql -XqAt -v ON_ERROR_STOP=1 "$@"
