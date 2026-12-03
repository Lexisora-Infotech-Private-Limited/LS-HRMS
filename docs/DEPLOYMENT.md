# Deploying Lexisora HRMS with Docker (this machine)

Runs the whole system — PostgreSQL, Redis, API, web portal and a mail outbox — as Docker containers.
Commands are for Windows, run from the repository root (`lexisora-hrms`).

**Quickest way:** double-click **`deploy.bat`** (or run `deploy.bat start`). It checks Docker, creates
`.env.prod` on the first run (asks: real company or demo), builds, starts, waits until healthy and
prints the addresses and logins. The menu also has Stop, Restart, Status, Logs, Rebuild, Backup,
Build tracker installer, Open portal and Reset. Every menu item is also an argument:
`deploy.bat start | stop | restart | status | logs | rebuild | backup | tracker | open | reset`.

The sections below are the same steps done by hand.

## 1. Prerequisites

- Docker Desktop running (WSL 2 backend).
- Ports: web portal **8080** (or the first free of 8088 / 8090 / 8180 — `new-env.ps1` picks it and
  prints the address); the portal is also available on **8081** and **80**. API / desktop tracker:
  **4000**. Database browser: **8082** (localhost only; use an SSH tunnel for remote access).
  Mail outbox: **8026**. The configurable ports are set in `.env.prod`.
  Stop the development servers (`pnpm dev`) first — they also use port 4000.

## 2. Create the environment file (once)

Your real company:

```powershell
powershell -ExecutionPolicy Bypass -File deploy\new-env.ps1
```

It generates strong secrets and asks for the company name, the workspace address people type at
sign-in (e.g. `lexisora.hrms.app`) and the first admin's name, email and password.

Or a demo company with sample data (every demo user's password is `password`):

```powershell
powershell -ExecutionPolicy Bypass -File deploy\new-env.ps1 -Demo
```

The result is `.env.prod` (git-ignored). **Back it up** — `DATA_ENCRYPTION_KEY` is needed to read
encrypted fields (PAN, Aadhaar, bank accounts, salary structures).

## 3. Start

```powershell
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
docker compose -f docker-compose.prod.yml --env-file .env.prod logs -f api   # watch first start
```

On first start the API applies the database schema and creates your workspace (or the demo data).
Then open the web portal address printed by `new-env.ps1` (e.g. **http://localhost:8080**) and sign in with the workspace address and the admin you entered.

| What | Where |
|---|---|
| Web portal | http://localhost:8080 |
| Web portal (alternate) | http://localhost:8081 |
| API health | http://localhost:4000/api/v1/health |
| Database browser (Adminer) | http://localhost:8082 |
| Invite / password-reset emails (until SMTP is configured) | http://localhost:8026 |

Adminer connects to PostgreSQL using server `postgres`, database `hrms`, and username `hrms`.
Use the `POSTGRES_PASSWORD` value from `.env.prod`. To access Adminer from your computer, create
an SSH tunnel with `ssh -L 8082:127.0.0.1:8082 <user>@<server>` and open http://localhost:8082.
The browser is intentionally not exposed directly to the public internet.

## 4. First steps as admin (real company)

1. **People → Employees → Masters**: departments, designations, branches.
2. **People → Shifts** and **Work locations**: office hours, grace, weekly offs; biometric-only vs remote.
3. **Admin → Attendance policy**: office vs remote rules (auto-idle, screenshots, idle deduction).
4. **Time → Leave setup**: leave types and credits; holidays.
5. **People → Employees → Add employee** (or **Import CSV**): each person gets an invite email to set a
   password and complete paperless onboarding.
6. **Admin → Roles & access**: adjust what each role can do.
7. Salary structures and **Finance → Payroll run** once attendance and timesheets are flowing.

## 5. Desktop tracker for remote staff

**Automatic:** every merge to `main` builds the installer in CI (job `tracker-windows`, which also writes
`latest.json`). The deploy job copies both to the server (`.tracker-release/`) and `deploy.sh` publishes
them, unless the same or a newer version is already published. To ship a new tracker version, bump
`version` in `apps/tracker/package.json` and merge. Nothing has to be uploaded by hand.

**By hand**, e.g. to publish right away, or with release notes: build on a Windows PC and upload:

```powershell
deploy.bat tracker                                   # same as menu [8]
# or: powershell -ExecutionPolicy Bypass -File deploy\publish-tracker.ps1 [-ServerUrl https://hrms.example.com] [-Notes "..."]
#     ... -InstallerPath <exe built in CI>   upload a CI build      ... -Local   this PC's Docker stack instead
```

- The server the app connects to out of the box is `serverUrl` in `apps/tracker/tracker.config.json`
  (the live HRMS). Change it there (or pass `-ServerUrl` / set `LEXISORA_SERVER_URL`) if the live
  address changes; unpaired trackers move to the new build's server when they are updated.
- The script asks for a **platform-admin** login on that server and uploads the installer
  (`POST /api/v1/tracker/releases`). Employees download it from **My profile → Devices → Download for
  Windows**; installed trackers see it under **Settings → Check for updates**. Bump `version` in
  `apps/tracker/package.json` before publishing an update.
- Employees sign in to the tracker with the same email and password as the web portal; the workspace
  is optional (the server finds it from the email). Accounts without an employee record are told to
  ask HR — the tracker needs an employee to record time against.
- The installer is not code-signed, so Windows shows "Windows protected your PC" on first run:
  **More info → Run anyway**. Only an Authenticode certificate (`CSC_LINK` / `CSC_KEY_PASSWORD` at build
  time, or Azure Trusted Signing) removes that warning.
- **Smart App Control** (Windows 11, Windows Security → App & browser control) blocks unsigned apps
  outright: no "Run anyway", the tracker simply won't start. Check a PC with
  `(Get-ItemProperty HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy).VerifiedAndReputablePolicyState`
  (1 = on, 2 = evaluation, 0 = off). Until the app is code-signed, Smart App Control must be off on
  PCs that run the tracker. It also stops the NSIS build on the build PC ("spawn UNKNOWN"): build
  where it is off, or in GitHub CI (job `tracker-windows`, repo variable `LEXISORA_SERVER_URL`,
  optional secrets `CSC_LINK` / `CSC_KEY_PASSWORD`), then publish that file with
  `deploy\publish-tracker.ps1 -InstallerPath <file>`.
- Share the single `Lexisora-Tracker-Setup-<version>-x64.exe` (or the portal link), not a zip of
  `dist\win-unpacked`.

## 6. Access from other computers on your network

Find this PC's IP (`ipconfig`), allow ports 8081 (or the configured web port) and 4000 in Windows
Firewall, and set in `.env.prod`:

```
WEB_ORIGIN=http://<this-PC's-IP>:8081
COOKIE_SECURE=false
```

then `docker compose -f docker-compose.prod.yml --env-file .env.prod up -d`. For internet access put
an HTTPS reverse proxy (e.g. Caddy) in front of port 8080 and set `COOKIE_SECURE=true`.

## 7. Real email

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM` in `.env.prod` (e.g. Google
Workspace, Microsoft 365, Amazon SES, Zoho) and restart the API:
`docker compose -f docker-compose.prod.yml --env-file .env.prod up -d api`.

## 8. Backups

```powershell
powershell -ExecutionPolicy Bypass -File deploy\backup.ps1     # → backups\<timestamp>\ (DB dump + files)
```

Schedule it daily with Windows Task Scheduler and copy `backups\` and `.env.prod` somewhere off this PC.

## 9. Updates

```powershell
git pull
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```

Data stays in the `pgdata` and `storage` Docker volumes. Take a backup before every update.

On Linux (or Git Bash), `./deploy.sh` pulls `main`, rebuilds and starts the Compose services, prunes
unused images, and checks the API health endpoint for up to 30 seconds. It does not make a backup;
run the backup procedure before updating production. The API container applies committed Prisma
migrations on startup when migration files are present.

GitHub Actions deploys automatically after a successful CI run for a push to `main`. Configure
`SERVER_HOST`, `SERVER_USER`, and `SERVER_SSH_KEY` under **Settings → Secrets and variables → Actions**
so the workflow can connect to this server.

Schema changes must ship as migration files: after editing `apps/api/prisma/schema/*.prisma`, run
`pnpm --filter @lexisora/api prisma:migrate` and commit the new folder under `prisma/schema/migrations/`.
`db push` (and `db:sync`) only change your local database — production never sees those changes.

## 10. Stop / start

```powershell
docker compose -f docker-compose.prod.yml --env-file .env.prod stop     # stop (data kept)
docker compose -f docker-compose.prod.yml --env-file .env.prod start    # start again
```

Do **not** run `docker compose … down -v` — `-v` deletes the database and uploaded files.
