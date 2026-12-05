# Stability 01B release candidate

Candidate code/test revision: 0b5d002e8850e070c2ab4c7f828e1f1ec3df6179.
Production source comparison on 2026-12-05: both deployed Railway collector functions exactly match their respective railway/functions/*-collector.baseline.ts files. Both use Bun 1.4.4; no staged changes on either function.

## Release gates
- Local Bun suite: 34 tests; Python unittest suite: 21 tests; existing contracts green.
- Validate strict calendar parser against actual archived or read-only Rikstoto schedule responses before deployment.
- Review malformed nested pool entries, capture timestamps after retries and long Retry-After handling before approving release.
- Confirm production cron and source configuration immediately before staging.
- Explicit release approval; no changes to main or production during testing.

## Deployment
Use the exact approved Git revision for both collector source files and the two Python ingest services. Railway functions require source upload; verify byte equality with GitHub after deployment. Preserve existing cron, environment variables and storage. Do not modify other services. Verify successful deployments and subsequent cron execution; deployment success alone is insufficient.

## Rollback
Restore the exact baseline TypeScript files to their corresponding Railway functions, preserving runtime and cron. Restore both Python ingest services to the previously approved 01A revision 29571d4cb5c44fa646936ceecd77dfcd4c9f0c8d after confirming actual pre-release source pins. Verify deployed source and runtime status. Do not delete or rewrite historical storage. Record rollback in GitHub and synchronize local worktrees. The additive calendarValidated state field may remain; baseline ignores it.

## Limitations
In-memory tests are not live S3 integration. Local Bun 1.4.5 differs from production 1.4.4. Long Retry-After is not persisted across cron invocations. Six-hour empty calendar interval is provisional. Real API compatibility remains unverified.

## Final consolidation — 2026-12-05

Candidate code revision: 2458f38e38a565ce7be8df456e26b41fcf12a7ee. Final documentation commit may follow without changing executable code.

Evidence: 63 TypeScript tests passed on Bun 1.4.4 and 21 Python tests passed at prior candidate; live isolated S3 probe passed for both collectors using AWS SDK 3.1185.0 and Bun 1.4.4, including stale ETag rejection, concurrent maximum and cleanup. Final candidate adds one calendar regression test; require 64 TypeScript + 21 Python passes. Production SDK version remains unverified; do not represent local SDK as production dependency. Verify runtime dependency resolution before release. Known future target omitted by a response without coverage of its date now fails closed before state writes. This may surface a cron failure rather than silently losing a target.

Main comparison at d87dd77: 0 main-only, 47 candidate-only commits. Recheck immediately before any fast-forward. Main updates can trigger core deployment; obtain explicit approval and verify core impact. Settlement branch remains separate and must not be overwritten. Deploy four scoped services only after approval; keep cron and variables unchanged. Verify exact collector source equality and ingest commit pins after deployment. Rollback to archived baseline functions and ingest 29571d4; do not delete historical objects. Existing cooldown state may remain and is ignored by baseline. Do not force-push main. Synchronize local worktree after approved merge without overwriting untracked user files.

Release remains HOLD pending final regression evidence, dependency verification and approval. Prefer deployment outside active race capture window. Real long winter pause behavior remains observational.
