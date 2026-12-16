# ECOM OS / CoS stable integration

Upstream is `https://github.com/totec448-spec/chat-on-steroids.git`. Use the
creator's stable release tag, not a moving `main` branch or a prerelease.
The native-first candidate uses `fix/ecom-cos-native-first-20261216`.
Its source helper pins the reviewed baseline `f3dcbfffe78c7006329226479cd61944afd00e93`
and a separate owner tracking ref, preserving the previous branch and its
anti-rewrite history. The deployed Guardian still follows the prior branch
until verified promotion of the native-first helper and its checksum policy.
Do not overwrite the old tracking ref or change the official update channel.
New ECOM OS improvements should preserve the native upstream behavior.

The existing Guardian release check supplies the stable version to
`scripts/ecom-upstream-integration.py`. The helper resolves the official tag and
the owner branch to exact Git objects, verifies the version, and creates a
merge candidate with both parent commits. It never resets an active worktree,
overwrites a candidate, or silently accepts a rewritten tag or owner history.

Candidate preparation is **not deployment approval**. A candidate must pass
the native upstream build/test pipeline and the ECOM OS regression tests,
including owner-bound Goal/Loop, Compact/Resume, mission tracking, extension
wake/reconnect, duplicate delivery, and both platform packaging/smoke tests.
The existing installers remain responsible for backup, idle checks, restart,
rollback and live readback. A packaged ECOM OS fork must use its own release
channel, not an unmodified official binary auto-update which can erase the
custom code. Keep PC and VPS packages on the same verified source commit.

`UPSTREAM_ALREADY_INTEGRATED` is a source comparison, not a proof of the
running binary. `CANDIDATE_PREPARED` requires validation before promotion.
Conflicts, upstream or owner ref rewrites, and unavailable release metadata
leave the current installation unchanged. No new scheduler or paid build
service is required. The automatic promotion and installation of a future
candidate must be verified separately before being reported as operational.
