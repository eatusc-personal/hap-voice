#!/bin/zsh
# Keeps the phone agent true. Run on a timer (hap-kb's bin/run-reindex.sh does).
#
#   1. Copies any call that did not reach the dashboard, and sends any caller
#      message that nobody was told about yet.
#   2. When the website's facts or the phone rules changed: tests them first,
#      without a call, then publishes. A failed test publishes nothing, and
#      callers keep hearing the old facts.
#
# Exit 0 = all good. Otherwise every problem is on a line starting "PROBLEM:",
# and the caller of this script must tell a person.
cd "$(dirname "$0")/.." || exit 1
# Start clean: the job that calls this exports its own DATABASE_URL and keys,
# and they would win over this app's .env.local.
if [ -z "$SYNC_CLEAN" ]; then
  exec env -i SYNC_CLEAN=1 HOME="$HOME" USER="$USER" TMPDIR="${TMPDIR:-/tmp}" LIBRARY_NO_ALERT="$LIBRARY_NO_ALERT" \
    PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" "$PWD/bin/sync-agent.sh"
fi
STATE=.sync-state; mkdir -p $STATE
BAD=0
problem() { echo "PROBLEM: $1"; BAD=1; }

OUT=$(npx tsx scripts/check-calls.ts --recover --quiet 2>&1) || problem "phone calls are missing from the dashboard. $(echo "$OUT" | tail -2)"
OUT=$(npx tsx scripts/send-alerts.ts 2>&1) || problem "$(echo "$OUT" | tail -1)"

OUT=$(node scripts/check-backup.mjs 2>&1) || problem "if Retell refuses a call, our own setup can't answer it: $(echo "$OUT" | tail -1)"

if ! OUT=$(node scripts/build-knowledge.mjs .knowledge-next.md 2>&1); then
  problem "could not read the website's facts. $(echo "$OUT" | grep Error | head -1)"
  exit 1
fi
NOW=$(cat .knowledge-next.md knowledge.md lib/llm/openrouter.ts lib/retell.ts approved-answers.json lib/answers.ts | shasum | cut -c1-16)
OUT=$(node scripts/check-answers.mjs .knowledge-next.md 2>&1) || problem "some approved phone answers are switched off until someone updates approved-answers.json. $(echo "$OUT" | head -3)"
[ "$NOW" = "$(cat $STATE/published 2>/dev/null)" ] && { echo "phone agent: up to date"; exit $BAD; }
# The same facts already failed: say so again, but don't pay for the test again.
if [ "$NOW" = "$(cat $STATE/failed 2>/dev/null)" ]; then
  problem "new facts are still NOT on the phone line. $(cat $STATE/failed-why)"
  exit 1
fi

echo "phone agent: something changed, testing"
# On the model our own setup answers with: all 74 cases, about 30 cents. Cheaper
# ones (gpt-4.1-nano, gemini-2.5-flash-lite) failed 11 and 36 cases on 2026-12-31.
if ! SITE_FACTS_FILE=.knowledge-next.md node scripts/test-agent.mjs --local openai/gpt-4.1-mini --retry --out $STATE/answers.md > $STATE/test.txt 2>&1; then
  # A run that broke (network, credit) is tried again next time; a failed case is not.
  WHY=$(grep -E '^FAIL' $STATE/test.txt | head -4)
  if [ -n "$WHY" ] && ! grep -q '^ERROR' $STATE/test.txt; then
    echo "$WHY" > $STATE/failed-why; echo "$NOW" > $STATE/failed
  fi
  if [ -n "$WHY" ]; then
    problem "new facts NOT put on the phone line, the test failed. $WHY"
  else
    problem "new facts NOT put on the phone line, the test could not run. $(grep -m1 -E '^ERROR|Error' $STATE/test.txt | cut -c1-200)"
  fi
  exit 1
fi
tail -4 $STATE/test.txt | head -2
mv .knowledge-next.md knowledge-site.md
OUT=$(npx tsx scripts/publish-agent.ts 2>&1) || { problem "the test passed but publishing failed. $(echo "$OUT" | tail -1)"; exit 1; }
echo "$NOW" > $STATE/published
echo "$OUT"
exit $BAD
