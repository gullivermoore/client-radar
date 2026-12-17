# Client Radar 3.0.0 on Cloudflare

A Worker with its own D1 database, the same page, Google sign-in. Built like Arcturus 10.

- `src/` the Worker: `/api` (the page's actions, same protocol as the Apps Script), `/api/helper` (the Sheet's script calling in).
- `public/` the page (`index.html`, pointed at `/api`) and `admin.html` (copy tool, People, keys, Make live). Admin = `SUPER_ADMINS`.
- Envs in `wrangler.jsonc`: `next` = rehearsal Worker `clientradar-next` (workers.dev), `live` = Worker `clientradar` on clientradar.sundaytreat.com. Both use the D1 database `clientradar`.
- Client codes come from BOARD's live database (`BOARD_DB`, read only).
- The Sheet's script (`../apps-script/Code.gs` 3.0.0) stays as a helper for what only Google can do:
  calendars (asked for on demand, kept 10 minutes), the copy export, the 06:00 Gmail check and the 02:00 backup.
  Both sides share `HELPER_KEY` (Admin > Connect the Sheet, then Script Properties in the Sheet).
- ST Hub check: a `HUB_KEY` secret on the Worker (Settings > Variables and secrets), as in every other app. Off when empty.

## Test

`npm install`, then `npm run test:local` (wrangler dev on a fresh local database with a pretend Sheet; nothing leaves the machine).
`CR_CONTACTS=1000 npm run test:local` for a full-size copy.

## Set up (once)

1. Cloudflare: create D1 `clientradar` (Western Europe) (done 17 Dec: 978ddcdc-704b-4ece-ade5-f3faff574213).
2. Workers & Pages > Create > Import a repository: this repo, root directory `worker`, deploy command `npx wrangler deploy --env next`, Worker name `clientradar-next`. (Done 17 Dec; builds from branch `claude/project-thread-ukeise` until this merges, then switch it to `main`.)
3. Add the Worker's workers.dev address as an Authorised JavaScript origin on the Google OAuth client.
4. Sheet: paste `apps-script/Code.gs` 3.0.0, run `authorize()`, Deploy > Manage deployments > edit > New version (same URL).
5. Sign in on the rehearsal Worker as a super admin, Admin > Connect the Sheet, paste the key into the Sheet's Script Properties as `HELPER_KEY`.
6. Admin > Copy from the Sheet. Every count must say Match.

## Switch-over evening

1. In the Sheet's script run `clientRadarHasMoved()` (the old page stops taking changes).
2. Admin > Copy from the Sheet (final copy), check every line says Match.
3. Worker `clientradar` > Settings > Build: root directory `worker`, deploy command `npx wrangler deploy --env live`. Retry the build.
4. Check clientradar.sundaytreat.com shows 3.0.0, sign in, open a contact, check To sort.
5. Admin > Make live, type CLIENT RADAR IS LIVE.

Undo before step 5: set the build back (root `/`, `npx wrangler deploy`), run `clientRadarMovedUndo()` in the Sheet.
