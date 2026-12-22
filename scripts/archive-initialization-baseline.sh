#!/usr/bin/env bash
# Publish a technical, version-addressed archive only after main's complete CI.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${GITHUB_REF:-} == refs/heads/main ]] || {
  echo 'Database archive publication requires main CI' >&2; exit 1;
}
[[ ${GITHUB_EVENT_NAME:-} == push || ${GITHUB_EVENT_NAME:-} == workflow_dispatch ]] || exit 1
dir=${1:?Missing verified artifact directory}
id=$(node scripts/baseline-manifest.mjs verify "$dir" "$GITHUB_SHA")
[[ $id =~ ^[0-9a-f]{64}$ ]] || exit 1
tag="acf-db-baseline-$id"
check_dir=$(mktemp -d /tmp/acf-existing-baseline.XXXXXX)
trap 'rm -rf "$check_dir"' EXIT

if gh release view "$tag" --json isDraft,isPrerelease > "$check_dir/release.json" 2>/dev/null; then
  jq -e '.isDraft == false and .isPrerelease == true' "$check_dir/release.json" >/dev/null
  echo "Database baseline already archived: $tag"
else
  # Never attach a verified asset to an unrelated preexisting tag, or
  # overwrite a release if a previous upload was interrupted.
  if gh api "repos/$GH_REPO/git/ref/tags/$tag" >/dev/null 2>&1; then
    echo "Database archive tag exists without a readable release: $tag" >&2; exit 1
  fi
  gh release create "$tag" \
    "$dir/acf-baseline-candidate.sql" \
    "$dir/acf-baseline-candidate.sha256" \
    "$dir/acf-baseline-inventory.jsonl" \
    "$dir/acf-baseline-manifest.json" \
    --target "$GITHUB_SHA" --prerelease \
    --title "ACF database baseline ${id:0:12}" \
    --notes "Technical archive from verified main commit $GITHUB_SHA. For a new isolated Supabase database only. Contains schema, permissions and default settings; no user or business data. Not an application release or an upgrade for an existing database."
fi

# Verify the durable copy, including previously existing archives. The
# archive ID deliberately tolerates a different frontend commit and random
# pg_dump restrict key, but the archived SQL and inventory must match their
# own exact hashes. Never replace those files with a newer dump.
gh release download "$tag" --dir "$check_dir" --pattern 'acf-baseline-*'
saved_id=$(node scripts/baseline-manifest.mjs verify "$check_dir")
[[ $saved_id == "$id" ]] || { echo 'Archived baseline identity mismatch' >&2; exit 1; }
saved_commit=$(jq -er '.source_commit' "$check_dir/acf-baseline-manifest.json")
gh api "repos/$GH_REPO/git/ref/tags/$tag" > "$check_dir/tag.json"
jq -e --arg sha "$saved_commit" '.object.type == "commit" and .object.sha == $sha' "$check_dir/tag.json" >/dev/null
echo "Verified durable database archive: $tag"
