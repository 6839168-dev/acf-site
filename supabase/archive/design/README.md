# Historical design sources

These SQL files are archived snapshots, not installation inputs. The canonical executable schema history is in `supabase/migrations/`. Current batch regressions live in `supabase/tests/current/`. Do not edit historical snapshots to implement new behavior; use a new migration and regression test. The existing legacy test sequence remains unchanged until a fresh baseline has passed equivalent coverage.
