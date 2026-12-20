#!/usr/bin/env bash
# Waits until every check reported on a commit has finished, then passes only if all of them
# are green and every required one ran. Both promotions use it.
#
#   wait-for-checks.sh <commit sha>
#
# Environment:
#   REPO             owner/name
#   REQUIRED         check names that must have run, one per line (e.g. "SonarCloud Code Analysis")
#   SELF             this job's own name, left out (it is still running)
#   ONLY_REQUIRED    "1": look at the REQUIRED checks only, and nothing else on the commit
#   IGNORE           check names left out entirely, one per line: whatever they report
#                    (e.g. Greptile, when it isn't wanted for this promotion)
#   TIMEOUT_MINUTES  how long to wait for running checks (default 60)
#
# Every check counts, not only the required ones: an app or workflow that reported a failure
# on the commit blocks the promotion too. A re-run replaces an earlier result.
set -euo pipefail

sha=$1
deadline=$((SECONDS + ${TIMEOUT_MINUTES:-60} * 60))
work=$(mktemp -d)
ignore=$(jq -Rsc 'split("\n") | map(select(length > 0))' <<< "${IGNORE:-}")
only=$(jq -Rsc 'split("\n") | map(select(length > 0))' <<< "$([[ "${ONLY_REQUIRED:-}" = 1 ]] && printf '%s' "${REQUIRED:-}")")

report() {
  {
    echo "Checks on \`${sha:0:7}\`:"
    echo
    echo "| Check | Result |"
    echo "| --- | --- |"
    jq -r '.[] | "| \(.name) | \(.state) |"' "$work/all.json"
    echo
    printf '%s\n' "$@"
  } >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
}

while :; do
  # The latest run of each check, per app (CodeQL reports twice: the job and the code scan).
  gh api --paginate "repos/$REPO/commits/$sha/check-runs?per_page=100" --jq '.check_runs[]' \
    | jq -s --arg self "${SELF:-}" '
        [ .[] | select(.name != $self) ]
        | group_by([.name, .app.slug]) | map(max_by(.id))
        | map({ name, state: (if .status != "completed" then "pending" else .conclusion end) })' \
    > "$work/checks.json"
  # Commit statuses: some apps report this way instead.
  gh api "repos/$REPO/commits/$sha/status" --jq '[.statuses[] | { name: .context, state: .state }]' \
    > "$work/statuses.json"
  jq -s --argjson ignore "$ignore" --argjson only "$only" '
      add
      | map(select(.name as $name | ($ignore | index($name) | not) and (($only | length) == 0 or ($only | index($name)))))' \
    "$work/checks.json" "$work/statuses.json" > "$work/all.json"

  failed=$(jq -r '.[] | select(.state | IN("success", "skipped", "neutral", "pending") | not) | "- \(.name): \(.state)"' "$work/all.json")
  pending=$(jq -r '.[] | select(.state == "pending") | "- \(.name)"' "$work/all.json")
  # A required check must have passed: one that never ran is waited for, and one that ran but
  # was skipped (e.g. dependency review in a run started without its inputs) fails.
  missing=""
  while IFS= read -r name; do
    [[ -z "$name" ]] && continue
    if ! jq -e --arg n "$name" 'any(.[]; .name == $n)' "$work/all.json" > /dev/null; then
      missing+="- $name"$'\n'
    elif ! jq -e --arg n "$name" '[.[] | select(.name == $n) | .state] | any(. == "pending") or all(. == "success")' "$work/all.json" > /dev/null; then
      failed+=$'\n'"- $name: required, but $(jq -r --arg n "$name" '[.[] | select(.name == $n) | .state] | unique | join(", ")' "$work/all.json")"
    fi
  done <<< "${REQUIRED:-}"

  if [[ -n "$failed" ]]; then
    failed=${failed#$'\n'}
    report "**Not green:**" "$failed" "" "Nothing was merged. Fix it, push, and run this again."
    exit 1
  fi
  if [[ -z "$pending" ]] && [[ -z "$missing" ]]; then
    report "All green."
    exit 0
  fi
  if [[ "$SECONDS" -ge "$deadline" ]]; then
    report "**Still running:**" "${pending:-none}" "**Never started:**" "${missing:-none}" "" \
      "Gave up waiting; nothing was merged. Run this again once they finish."
    exit 1
  fi
  echo "Waiting for: $(printf '%s %s' "$pending" "$missing" | tr '\n' ' ')"
  sleep 30
done
