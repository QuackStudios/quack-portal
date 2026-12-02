# Google reporting automation

The staging Worker runs `* * * * *` in UTC. Each invocation processes at most one due Google property. GA4 is due again after 120 minutes and Search Console after 1,440 minutes. The minute trigger drains the queue across workspaces, so these are target intervals and a full queue can add delay. The Worker opens the existing restricted Hyperdrive connection. The schedule has no HTTP endpoint and needs no user session.

`GOOGLE_GA4_SYNC_MINUTES` and `GOOGLE_GSC_SYNC_MINUTES` set the target intervals. `GOOGLE_REALTIME_ENABLED` controls the optional 30-minute Realtime panel. The staging configuration enables it. Local development defaults to Realtime off and can continue using the manual Sync actions or `npm run sync:google` for explicit organisations. [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)

## Scheduling and recovery

Migration `010_google_automation.sql` adds a per-connection due time, targeted indexes and a scoped Realtime cache. A narrow database function finds one eligible assignment without returning any token. It filters out disconnected, unassigned, quarantined and unconfigured connections. The Worker enters the existing transaction-local organisation scope before reading the connection or using the reporting service. An advisory transaction lock prevents overlapping scheduled invocations. The existing connection and grant locks coordinate manual requests with scheduled work. PostgreSQL releases the locks on commit, rollback or connection loss.

Each job refreshes the default current and previous rolling 30-day periods with one access token for both windows. GA4 uses the workspace calendar for the requested range and retains Google’s property time zone. Search Console uses Pacific Time for both periods and requests only finalised results. Both providers replace the exact same workspace, provider and date-window snapshot on repeated success. A failed refresh leaves the last successful data in place. The existing 30-minute Core cache and backoff still apply. The scheduler retries quota or backoff errors after 30 minutes, temporary failures after 15 minutes, and rejected authorization after six hours. A reconnect or property reassignment makes the new assignment eligible again.

Google supports preliminary daily `dataState: all` and hourly `dataState: hourly_all`. The API can identify incomplete days or hours through response metadata. Staging keeps these figures out of finalised Search Console reporting. The portal derives the latest date shown from dated rows that Google returned. A gap can also mean there was no reportable activity on that date. [Search Analytics API](https://developers.google.com/webmaster-tools/v1/searchanalytics/query)

## Dashboard and agency monitoring

The portal reads persisted reports on load. The dashboard checks PostgreSQL for newer snapshots and enquiry data every two minutes while it is visible. The enquiry inbox reloads its rows only after the enquiry revision or reporting date changes. Standard dashboard reads do not call Google. If the default rolling view has no exact snapshot, the analytics page can show a saved window up to three days earlier and labels its dates. GA4 headline comparisons and conversion calculations still require the matching reporting window and compatible time zones. The manual Sync action remains available for troubleshooting and alternate date ranges.

The Website Analytics page shows the last successful sync, the date of the latest available rows within the displayed snapshot and overdue or failed refresh states. Settings & Integrations and Agency Admin show the last attempt, next expected sync and last error for the selected workspace. Agency Admin also lists up to 200 current sync issues across workspaces. Clients receive freshness metadata only for their own workspace.

Live Analytics requests one `activeUsers` metric for GA4’s last 30 minutes. The browser checks about every 90 seconds while Website Analytics is visible and pauses on navigation or when the tab is hidden. PostgreSQL shares a 90-second cache for all viewers of that property. Failed Realtime requests retain the last count with its timestamp and apply a five-minute temporary failure cooldown, a 15-minute quota cooldown or a one-hour authorization cooldown. Realtime uses its own API quota. [GA4 Realtime API](https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/runRealtimeReport) · [GA4 quotas](https://developers.google.com/analytics/devguides/reporting/data/v1/quotas)

## Example daily load

Assumes both providers are connected for every client, two scheduled windows per job, the default intervals, no retries or manual runs and no Realtime viewers.

| Connected clients | GA4 Core calls | Search Console calls | OAuth token exchanges | Scheduled Worker invocations |
| --- | ---: | ---: | ---: | ---: |
| 1 | 120 | 8 | 13 | 1,440 |
| 10 | 1,200 | 80 | 130 | 1,440 |
| 100 | 12,000 | 800 | 1,300 | 1,440 |

The queue has 1,440 daily slots. At the default intervals, 100 clients consume about 1,300 slots during a healthy day. Repeated failures or many assignments can delay the target cadence. Increase the configured intervals before capacity is reached to serve more clients with the same one-property limit. Realtime adds up to around 40 Google calls and 40 OAuth exchanges per actively viewed property-hour, shared across viewers. Dashboard and Realtime HTTP requests are additional Worker invocations. Google charges GA4 quotas in tokens rather than requests and has separate Core and Realtime pools. The Search Console query load depends on date ranges and dimensions. [Search Console usage limits](https://developers.google.com/webmaster-tools/limits)

No paid Cloudflare service is required for the current staging setup within Free limits. Monitor Worker CPU, invocation and Hyperdrive query limits as traffic grows. The Free plan allows 10 ms of CPU per Cron invocation and 100,000 Hyperdrive statements per day. Network wait time is separate from CPU. A single minute slot limits the amount of work per invocation. [Worker limits](https://developers.cloudflare.com/workers/platform/limits/) · [Hyperdrive pricing](https://developers.cloudflare.com/hyperdrive/platform/pricing/)

## Staging verification

Worker version `1fb1c797-2661-428f-9e3d-9f12b2fc58e4` was deployed with the one-minute Cron. On 23 November 2026 at about 4:51 pm Brisbane time, the first observed GA4 job reused its recent snapshots and advanced its due time. The next invocation fetched and saved both daily Search Console windows. Separate staging checks made live manual requests for both providers and confirmed that immediate retries used cached data. A real GA4 Realtime read returned zero active users at the time of the check. The client-managed schedule and failure paths were verified with automated fixtures.
