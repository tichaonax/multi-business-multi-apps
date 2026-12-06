# Upgrading a server to organizations (MBM-384 / MBM-389 / MBM-390)

For a server that runs MBM from before organizations: **prod**, or any other
single-database server. Dev is already multi-organization; the workstation was
upgraded on 2026-12-06 (below).

**In short:** the normal deploy does it. There is nothing to run on the server.
Afterwards an HXI admin creates the system administrator in the app.

## What happens

1. **Deploy** (`.\deploy\deploy.ps1 -Target prod`, then type `prod`).
   `install-release.ps1` on the server:
   - backs up **every** database first (step 4);
   - creates the **system database** (`<main database>_system`, empty) and
     migrates the system, main and organization databases (step 6). The last
     line names each database, e.g. `databases: system 2/2 up to date, main
     567/567 up to date`; the deploy summary repeats it as `databases …`.
2. **First start of the new release.** The server sees a system database with
   no organization and makes today's database the default organization
   **HXI** (`hxi`): every module licensed, every user in the sign-in directory.
   Nothing in the main database changes. The log says:
   ```
   [Server] upgrade: this database is now the organization HXI (hxi); 32 module licences; N users can sign in
   [Server] organizations: 1 (single)
   [Server] databases: all 2 up to date (system 2, main 567)
   ```
   This happens once. If it fails, the server runs as before (one database),
   logs why, and tries again at the next start.
3. **Single mode.** With one organization, anything that doesn't say which
   organization it belongs to (tills and agents not enrolled, background jobs)
   goes to HXI. **Tills keep working without being enrolled.**
4. **The system administrator.** An HXI **admin** sees a yellow note on the
   dashboard: "🛡️ Set up the system administrator." → **Set up** →
   `/admin/system-administrator`: email, name, password (12+ characters) twice.
   - The email must not be anyone's sign-in (e.g. `you+system@…`).
   - Only while there is no system administrator, and only for an admin of HXI.
     Afterwards the page refuses.
   - Then sign out and sign in with that email: you land on `/system`.

## Before the prod deploy

- [ ] Dev and the workstation have the same release and pass their checks
      (POS till validation: `pos-till-validation.md`).
- [ ] Tills: the deploy summary says whether the POS app changes ("UPDATE THE
      TILLS"). 1.0.50 is the current one; every till must be on 1.0.38 or later
      before deploying (MBM-352).
- [ ] A quiet time: downtime is a few minutes ("MBM is being updated" page).
- [ ] The release's migrations are in the deploy summary ("migrations N new").

## After the prod deploy

- [ ] Summary: `result ok`, the new version, `databases … up to date` for system and main.
- [ ] The server log `C:\MBM\app\windows-service\daemon\multibusinesssyncservice.out.log`
      has the `[Server] upgrade:` line and `organizations: 1 (single)`.
      (The AI can read it over SSH.)
- [ ] Sign in as two or three different HXI users (an admin, a manager, a
      cashier on a till): same businesses and data as before.
- [ ] A sale on a till; reports open.
- [ ] HXI admin: the yellow note → create the system administrator → sign out →
      sign in with it → `/system` shows **HXI · default · N users · 32 licences**.
- [ ] `/system` shows **no red "Some databases are missing updates"** note.
- [ ] Keep the system administrator's password somewhere safe. A forgotten one:
      `node scripts\create-system-admin.js --reset` on the server.

## Do NOT yet

- **Register a second organization on prod** only when ready to enrol every
  till, agent and device: from the second organization on, work that doesn't
  say its organization is refused (multi mode).

## If something goes wrong

| What you see | What it means / what to do |
|---|---|
| `[Server] upgrade: could not set up the default organization` | Nothing changed; the server runs as before. Send the line to the AI. It is tried again at every start. |
| `upgrade: the default organization was created, but a later step failed` | HXI exists; users still sign in (single mode). The directory is rebuilt when users change. Send the line to the AI. |
| No yellow note for the HXI admin | The account isn't role *admin*, or a system administrator exists already (sign in with it). |
| Red note on `/system`: "Some databases are missing updates" | A database didn't get all migrations. On a deployed server the service already tried to catch up at start (the note says if that failed). Deploy again, or call the AI. Nothing to run by hand. |
| Deploy summary `databases … SOME ARE BEHIND` | Same as above; check `/system` and the install log. |
| Anything else after the deploy | `.\deploy\deploy.ps1 -Target prod -Rollback` puts the previous release back. The system database stays; a release from before organizations ignores it, and the next deploy finds HXI already there. |

## Every later release (MBM-390)

- The deploy migrates **every** database (system, main, each organization), and
  the summary's `databases` line shows each one.
- At every start the server checks each database against the release's
  migrations. On a deployed server a database left behind (an interrupted run,
  an older backup restored) is caught up **before** requests are taken; the
  result shows on `/system`.
- On a development machine `npm run db:deploy` migrates every database, and
  `npm run db:databases` shows what each one has. The server only warns there.

## The workstation (done 2026-12-06)

After `npm run build` and a restart of the `multibusinesssyncservice.exe`
service, the log showed the upgrade line: HXI, 32 licences, 18 users,
`organizations: 1 (single)`. An HXI admin then created the system
administrator from the dashboard note (audit: `SYSTEM_ADMIN_CREATE`) and
signed in with it to `/system`. Every step prod will go through has been done
on the workstation.
