#!/usr/bin/env bash
# Create or update this Release run's one comment on the merged version PR, so
# the PR links to the run and shows its latest result. Reruns edit the same
# comment. Usage: release-pr-comment.sh <pr-number> <markdown message>
set -euo pipefail

pr="$1"
message="$2"
[[ "$pr" =~ ^[0-9]+$ ]] || { echo "release-pr-comment: invalid PR number '$pr'" >&2; exit 1; }

run_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
marker="<!-- vercel-release-run:$GITHUB_RUN_ID -->"
body="$marker
$message

[Release run]($run_url)"

id=$(gh api "repos/$GITHUB_REPOSITORY/issues/$pr/comments" --paginate \
  --jq ".[] | select(.body | startswith(\"$marker\")) | .id" | head -n 1)
if [ -n "$id" ]; then
  gh api -X PATCH "repos/$GITHUB_REPOSITORY/issues/comments/$id" -f body="$body" >/dev/null
else
  gh api "repos/$GITHUB_REPOSITORY/issues/$pr/comments" -f body="$body" >/dev/null
fi
