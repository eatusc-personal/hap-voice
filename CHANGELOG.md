# Changelog

Notable changes to this project. Routine fixes and refactors are not listed.

## 2026-12-31

### Added
- Claude models (`claude-...`) can answer calls, and need `ANTHROPIC_API_KEY`. If Claude fails or takes over 5 seconds before it starts speaking, `openai/gpt-4.1-mini` answers through OpenRouter.
- Email to the team about each call and text (`CALL_EMAIL_URL`, `CALL_EMAIL_KEY_FILE`), and an alert when a caller leaves a message (`CALL_ALERT_COMMAND`).
- `npm run check:calls` checks that every Retell call reached the dashboard and can recover missed ones.
- `bin/sync-agent.sh` recovers missed calls, resends unsent messages, and tests changed facts or phone rules before publishing them.

### Changed
- The agent answers from the website's facts, hangs up when the call is done, and plays an apology instead of going silent.
- Replies start much sooner: speech is recognized during the caller's pause and spoken from the first sentence. Setting `WHISPER_PORT` keeps the speech model loaded.
