# Permission cutover candidate — packaged as migrations

The 18 feature files in this directory are the source text for the
20261217 migration batches in `supabase/migrations/` (batch 0 clears
legacy accounts/data, batches 1–4 install these files verbatim in CI
fresh-install order). CI applies the migrations and runs the `*-test.sql`
files here against them; it no longer installs design feature files
directly. Edit behavior in the migration batch and keep the design source
in sync, or regenerate the batch from these files.
