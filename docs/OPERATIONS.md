# Operations

Project: `theoysterstudios-crm-staging` (Firebase, Blaze plan). Live site: https://theoysterstudios-crm-staging.web.app

## Alerts (emailed to the project owner, never shown in the CRM)

Set up on production (`theoysterstudios-crm`) on 28 Dec 2026:

- **Budget:** ₹1,000 a month, emails at 50%, 90% and 100%. It only alerts; it never stops the site. Change it in Cloud
  Billing → Budgets & alerts. (Staging has Firebase's own ₹25 one.)
- **Site down:** "CRM is up" opens `/api/healthz` every 5 minutes from several countries; "CRM is down" emails when two or
  more places can't reach it. Change it in Cloud Monitoring → Uptime checks / Alerting.

Still to set up, if wanted:

### Error alert: tells you if the backend starts failing

1. Open https://console.cloud.google.com/logs/query and run:
   ```
   resource.type="cloud_run_revision"
   resource.labels.service_name="api"
   severity>=ERROR
   ```
2. **Actions → Create log alert**: name it "CRM API errors", notify at most **once per hour**, with your email as the channel.

## Routine tasks

| Task | How |
|---|---|
| Publish the current code | `firebase deploy --only functions,hosting` |
| Change a secret (database password, admin or support emails) | `firebase functions:secrets:set MONGODB_URI` (or `ADMIN_EMAIL`, `SUPPORT_EMAILS`), then redeploy |
| Restore the database | Firebase console → Firestore → `oyster-crm` → Disaster recovery: point-in-time (last 7 days) or a daily backup (kept 14 days) |
| Undo a bad release | Website: Firebase console → Hosting → release history → Rollback. Backend: `git checkout <last good commit>`, then `firebase deploy --only functions,hosting` |
| "Facebook hasn't shared the details of a new lead" | Meta refused that lead's answers. The CRM keeps being sent it for about 36 hours; if it never arrives, find it in Meta's Leads Centre by its lead id. The backend log line gives the form id and Meta's error code |
| Copy staging's data to production | `cd apps/api && node --env-file=.env.production copy-database.mjs` (needs `FROM_MONGODB_URI` and `TO_MONGODB_URI`). It only reads the source, checks every record, and won't touch a filled database without `--replace`. The Google, Instagram and Facebook connections are left out: reconnect them on the new site |
| Instagram access | Renewed automatically by the `daily` function (03:00 IST). If Instagram shows "Needs attention", an admin clicks Reconnect on Settings → Integrations |
| See backend logs | https://console.cloud.google.com/run → service `api` → Logs |
| Run the tests against Firestore | `cd apps/api && pnpm test:firestore` (uses `oyster-crm-test`, never the live database) |
