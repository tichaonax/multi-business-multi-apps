# System administration: organizations, tills, licences, backups (MBM-384 to MBM-390)

The **system administrator** runs `/system`: registers organizations, their
first admins, licences, tills and backups. It is not a user inside any
organization and sees none of their business data.

- Sign in with the system administrator's email on the normal sign-in page:
  you land on `/system`.
- The first one is created by an HXI admin from the dashboard note (see
  `organizations-upgrade.md`). More, or a forgotten password, on the server:
  `node scripts\create-system-admin.js` (`--reset` for a new password).
- Every action is in **Audit trail** (top menu).

## Modes

| Organizations | Mode | Meaning |
|---|---|---|
| none | one database, as before | Before the upgrade. |
| 1 (HXI) | single | Anything without an organization (tills and agents not enrolled, background jobs) goes to HXI. |
| 2 or more | multi | Every till, agent and device must be enrolled; work without an organization is refused. |

**Before registering a second organization**, enrol every existing till and
agent into HXI (Devices tab, below). Otherwise they stop working the moment
the second one exists.

## Register an organization

1. `/system` → **+ Register organization**: name, slug (lower case, e.g.
   `testorgb`), the first local admin's name, email, username, password.
2. **Expect:** "Registering… keep this page open" (a minute or more), then
   "<name> is registered. Its first local admin can sign in now." It gets its
   own database (`mbm_org_<slug>`) with every migration, the reference data
   and an umbrella business.
3. Give it licences (below): with none, its screens refuse to open.

## An organization's tabs

Open `/system` → the organization.

- **Businesses:** deactivate / reactivate a business (data kept).
- **Local admins:** add an admin; **Reset password** sets a temporary one.
  The admin must change it at the next sign-in ("Change your password") and
  then signs in again. The row shows "Must change password" until then.
- **Licences:** per module: **Licence** / **Renew** (optional end date),
  trial, grace, suspend. Licences are what makes modules open for that
  organization.
- **Devices:** enrol tills (`POS_TILL`) and agents.
  - **Create enrolment code (24 h)**: one use, shown once. On the till's PC:
    **Open in the POS app on this PC**, or type the code into the server's Edit
    form in the POS app, with a till name and the organization admin's sign-in.
  - **Revoke** a lost or retired device: it stops within a minute and needs a
    new code. People already signed in keep working until they sign out.
- **Backups:**
  - **Back up <name> now**: the organization's own database; the file is
    sealed to that organization and named
    `MBM-backup_<organization>_<type>_<server>_<date-time>.json.gz` (MBM-393).
  - **Restore into <name>**: a backup sealed for this organization only. A
    backup from another organization, or changed after it was made, is refused.
    - Since MBM-393 the seal uses the organization's own key (system database,
      `organizations.backupSealKey`), so it is valid on any server running the
      same organization, such as SRV1 after `restore-set.ps1`. A same-named
      organization set up separately elsewhere (for example a workstation
      upgraded to organizations by itself) has a different key, so to it the
      backup counts as unsealed.
    - **Give that other server the same key (MBM-394)**, from the workstation,
      for example prod's HXI key onto this workstation:
      `powershell -NoProfile -ExecutionPolicy Bypass -File deploy\workstation\copy-seal-key.ps1 -From prod -Organization hxi`.
      It shows only fingerprints, never the key, and ends with "OK … restore
      here sealed". The server needs a release with MBM-394. Afterwards, this
      workstation's own earlier backups of that organization count as unsealed
      here (they still restore after typing the confirmation). To compare keys
      by hand: `node scripts\organization-seal-key.js fingerprint hxi` on each.
    - An unsealed backup (made before MBM-388, a pre-MBM-393 backup brought from
      another server, or one with an unknown key) goes only into the default
      organization, after typing `restore unsealed backup` (audited).

On the `/system` front page:

- **Back up everything** backs up each active organization, one after another,
  then **Download all (N files)**. In the POS app, files go straight to Downloads.
- A **red note "Some databases are missing updates"** means a database doesn't
  have every migration of this release (MBM-390). Checked at every start; a
  deployed server already tried to catch up. Deploy again or call the AI;
  there is nothing to run here.

## Server-side backups and restores

- Every deploy backs up every database first (`C:\MBM\backups`, newest 10).
- `C:\MBM\setup\backup-now.ps1` backs up every database at any time, each with a
  fingerprint (`.manifest.json`: every table's rows and content, MBM-391).
- `restore-set.ps1 -Backup <main dump> -VerifyOnly` proves a backup restores exactly
  (into new databases, then dropped: nothing changes). Without `-VerifyOnly` it
  replaces the server's databases after that proof and keeps the old ones
  (`-PutBack <time>` brings them back). Moving to another server: `new-mbm-server.md` §8a.
- `restore.ps1` restores one `pg_dump` file into an empty database; it refuses to put
  an organization's or the system database's dump into a different database.

## Where to look

| What | Where |
|---|---|
| Server log | `C:\MBM\app\windows-service\daemon\multibusinesssyncservice.out.log`: `[Server] organizations: …`, `[Server] databases: …`, `[Server] upgrade: …` |
| Migrations on each database | deploy summary line `databases …`; `/system` red note; on a dev machine `npm run db:databases` |
| Who did what | `/system` → Audit trail |
| Till problems | `pos-till-validation.md`, "If stuck" |
