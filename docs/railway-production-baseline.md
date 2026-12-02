# Railway production baseline — 2026-12-02

Project: v75-market-collector. Environment: production. Cron expressions are UTC.
Observed service configuration:

| Service | Source | Cron |
|---|---|---|
| hest-market-ingest-cron | fix/v75-stability-01a | 2-57/5 * * * * |
| hest-stalltips-ingest-cron | fix/v75-stability-01a | 5-50/15 * * * * |
| v75-core-pipeline | main | */30 * * * * |
| v75-settlement-cron | fix/settlement-crash-handling | 20 5,22 * * * |
| v75-market-collector-cron | function-bun:1.4.4 | */5 * * * * |
| v75-stalltips-collector | function-bun:1.4.4 | */15 * * * * |
| v75-ui | function-bun:1.4.4 | none |
| v75-decision-api | function-bun:1.4.4 | none |

Both ingest services were deployed with requested pin 29571d4cb5c44fa646936ceecd77dfcd4c9f0c8d. All eight reported SUCCESS after deployment. This is an observed inventory, not an executable infrastructure definition. Other exact deployment revisions and function source contents remain to be inventoried.

Ingest start commands:
- python scripts/run_hest_market_cloud_ingest.py
- python scripts/run_hest_stalltips_cloud_ingest.py

Before any release, compare local Git, remote Git, deployed revisions, and Railway configuration. Reconcile drift before deployment. Preserve unrelated services and secret values. Record approved configuration changes in Git and synchronize the local checkout. Do not assume a Git push updates a pinned service. Integrate approved fixes into main through a reviewed release process.
