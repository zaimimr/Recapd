# Supabase Edge Functions

## Functions

### 1. `cleanup-orphaned-storage`
The weekly job scans event UUID folders in `event-photos` and `thumbnails`. It defaults to dry-run and reports candidate and deleted file counts. It checks the event ID before listing files and again before each batch of up to 100 files. Failed or missing counts block deletion.

Keep `ORPHAN_CLEANUP_ENABLED` unset until candidate counts reconcile and recovery has been tested. Setting it to `true` enables deletion. Event checks and storage removal are separate operations. Pause deletion during restores that reuse event IDs.

### 2. `cleanup-expired-events`
The daily job extends Pro albums and claims eligible events under a row lock. The app can also request deletion with a signed-in session and an event ID. The creator must still be a host.

Each batch reads up to 100 remaining keys under the event UUID in storage. Failed batches leave the event claimed for retry. After both buckets are empty, the database deletes the event and cascades to memberships and media records. The daily job clears deletion receipts older than seven days.

## Deployment

```bash
# Login to Supabase
supabase login

# Link to your project
supabase link --project-ref zfrpwfuihfpoqyexbwng

# Deploy functions
supabase functions deploy cleanup-orphaned-storage
supabase functions deploy cleanup-expired-events
```

## Setting up Cron Jobs

In your Supabase dashboard, go to **Database > Extensions** and enable `pg_cron`.

Then run the latest secure cron migration. It expects two Vault secrets:

```sql
SELECT vault.create_secret('YOUR_ANON_JWT_KEY', 'anon_key');
SELECT vault.create_secret('YOUR_RANDOM_CRON_SECRET', 'cron_secret');
```

After that, apply [`supabase/migrations/20260330_rotate_cron_jobs_to_secret_header.sql`](../migrations/20260330_rotate_cron_jobs_to_secret_header.sql).

## Manual Invocation

You can also invoke the functions manually:

```bash
# Via Supabase CLI
supabase functions invoke cleanup-expired-events
supabase functions invoke cleanup-orphaned-storage

# Via curl
curl -X POST 'https://zfrpwfuihfpoqyexbwng.supabase.co/functions/v1/cleanup-expired-events' \
  -H 'Authorization: Bearer YOUR_ANON_KEY' \
  -H 'x-cron-secret: YOUR_CRON_SECRET' \
  -H 'Content-Type: application/json'
```

## Response Format

Both functions return JSON with this structure:

```json
{
  "success": true,
  "message": "...",
  "results": {
    // Function-specific results
  }
}
```
