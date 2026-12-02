# AGENTS.md — Enterprise Command Center

React SPA + FastAPI gateway, deployed as a Databricks App. On the surface it's a
configurable widget dashboard; the strategic point is telemetry — pairing "see
data" with "take action" on one screen yields cause/effect rows that feed the
4-stage AI maturity model described in `README.md`.

The most important thing to internalize: **widgets, views, and agents are
database rows, not files in this repo.** They're authored in the app's own
Widget Studio / Agent Studio UI and stored (versioned) in Lakebase Postgres. Do
not look for a `src/widgets/` directory — there isn't one.

Scoped guidance lives in `server/AGENTS.md` and `src/AGENTS.md`. Read those
before editing either side.

## Commands

| Task | Command |
| --- | --- |
| Run both servers | `./dev.sh` |
| Frontend only | `npm run dev` |
| Backend only | `cd server && ../.venv/bin/uvicorn main:app --reload --port 8001` |
| Build frontend | `npm run build` (`tsc -b && vite build` → `dist/`) |
| Lint | `npm run lint` |
| Backend tests | `PYTHONPATH=server .venv/bin/python tests/test_agent_studio_store.py` |
| Python env | `uv sync --locked` (builds `.venv`; `dev.sh` runs it for you) |
| Change Python deps | edit `pyproject.toml`, then `./lock.sh` |
| Deploy | `databricks bundle deploy -t <target>` (targets in `databricks.yml`) |

Backend runs on **8001**, frontend on **5174**, and Vite proxies `/api` to
`127.0.0.1:8001` (`vite.config.ts`). `dev.sh` is the happy path: it clears both
ports, runs `uv sync --locked` to bring `.venv` in line with `uv.lock`, and tees
output to `backend.log` / `frontend.log` rather than the terminal — so read those
files when something fails to start.

### Python dependencies

Python is **3.13**, set by `requires-python` in `pyproject.toml` and by
`.python-version`; keep the two in step. The deployed App installs with uv from
`uv.lock` (`uv sync`) and starts through `uv run --frozen` (the command in
`app.yaml`). Three rules follow:

- **There is no `requirements.txt`, and adding one breaks the deploy quietly.**
  If it exists, Databricks Apps installs with pip instead, on Python 3.11, and
  ignores `pyproject.toml` entirely.
- **Declare everything the server imports.** uv-based Apps preinstall nothing,
  unlike pip-based ones, which is why `uvicorn[standard]` (uvloop, httptools) is
  spelled out rather than plain `uvicorn`.
- **Relock with `./lock.sh`, not bare `uv lock`.** The App downloads from the
  URLs in `uv.lock`, so they must be public PyPI; the corporate network refuses
  pypi.org, so the script resolves through the mirror and writes public URLs
  back. `uv lock --check --offline` confirms the lock matches `pyproject.toml`.

There is **no pytest harness**. Tests in `tests/` are written to run standalone
under plain `python3` (they insert `server/` on `sys.path` themselves), and they
deliberately cover only pure helpers so they need no Databricks credentials. Use
the venv interpreter to run them all: the file-parsing tests need pandas, openpyxl,
pypdf and python-docx. `server/AGENTS.md` lists each file with its expected count.
The TypeScript tests, `tests/link_state.test.ts`, `tests/linked_place.test.ts`, `tests/schedules.test.ts`,
`tests/discover_route.test.ts`, `tests/discover_page.test.ts`,
`tests/working_set.test.ts`, `tests/action_logs.test.ts` and `tests/studio_link.test.ts`, run under Node
instead; see the end of `src/AGENTS.md`.

## Layout

```
databricks.yml          Asset Bundle: app resource, env vars, per-target overrides
app.yaml                The App's start command (survives platform restarts)
dev.sh / deploy.sh      Local dev launcher / manual sync+deploy to an existing App
lock.sh                 Regenerates uv.lock with public PyPI URLs
RELEASE_NOTES.md        User-facing changelog, rendered in-app; update every change
pyproject.toml, uv.lock Backend deps and Python version (frontend deps in package.json)
server/                 FastAPI gateway — see server/AGENTS.md
  main.py               App factory, router registration, SPA catch-all
  database.py           Lakebase connection, schema selection, init_db
  db_pool.py            Connection pool behind get_db_connection
  agent_studio_store.py DB-backed CRUD for authored agents
  routes/               One module per API area, explicitly mounted in main.py
  services/             agent_runtime.py (in-process agent), databricks_service.py
                        app_help.py + app_guide.md (what agents know about this
                        app), code_patch.py (widget edit splicing),
                        conversation_store.py + upload_store.py + upload_tools.py
                        + file_extract.py (saved chats and attached files),
                        caller_identity.py (who is calling, cached),
 mcp_client.py (every MCP call, with real timeouts),
                        research_tools.py (studio SQL/Genie research),
                        data_migration.py (app-to-app snapshots),
                        app_links.py (the names in view links),
                        access.py (sharing: who may use or manage what),
                        drafts.py (drafts and published versions),
                       consolidation.py + access_migration.py (the
                       one-time move to drafts and sharing),
                       token_vault.py (OAuth refresh tokens, so
                       scheduled work runs as the user; its routes
                       are routes/oauth.py), scheduler.py +
                       schedule_store.py + recurrence.py (scheduled
                       reports and actions; routes/schedules.py),
                       background.py (work on a timer, once across
                       workers), capabilities.py (optional features:
                       off until set up), activity.py (who did what),
                       view_bundle.py (a view and its widgets as a
                       file: Export to file / Import view…),
                       view_catalog.py + view_signals.py (Discover: the
                       view catalog, its search, opens and favorites),
                       working_set.py (the sidebar's light list,
                       GET /api/apps/), content_archive.py
                       (archiving views and widgets, and the
                       sweep that archives what nobody uses),
                       studio_links.py (links from other apps that
                       open Widget Studio with a request filled in)
  middleware/auth.py    OBO token extraction and WorkspaceClient factories
  config/               Static config + settings.py (env var reads)
src/                    React SPA — see src/AGENTS.md
  api.ts                Relative-path fetch helpers (`/api/...`)
  widgetRegistry.ts     Loads DB-stored widgets at runtime; type contracts
  pages/ components/ hooks/ contexts/ store/
tests/                  Standalone Python tests (no pytest)
tools/                  Latency probes and a pool soak test, run against a server;
                        discover_scale_probe.py (Discover at 50,000 views)
dist/                   Build output; FastAPI serves it in production
```

## Non-negotiables

**On-Behalf-Of for data.** Every Databricks data operation runs as the
signed-in user via their forwarded OBO token, so Unity Catalog governs access
per user. There is exactly one deliberate exception, documented in
`server/services/agent_runtime.py`: LLM *inference* is signed by the app's
service principal (`AGENT_RUNTIME_LLM_AUTH=sp`) because per-user
foundation-model entitlements produced 403 "Unauthorized access to Org" for some
users. Inference touches no user data; every tool call still uses OBO. Discover's
embeddings are inference of the same kind and signed the same way
(`server/services/view_catalog.py`): the view catalog is embedded in the
background with nobody signed in, and only a view's own name, description, tab
names, domain and widget names are sent, never its data. Don't extend SP auth
beyond that without a comparable justification.

Scheduled and other unattended work is OBO too. It runs with the user's own
access token, which `server/services/token_vault.py` refreshes from the refresh
token that person granted this app when they connected: never the service
principal, never a PAT, and the vault has no fallback. See `server/AGENTS.md` →
*Token vault*. The scheduler's only exception is a developer's machine, where
`DEV_MODE=true` *and* `APP_ENVIRONMENT=local` together run schedules as the
local service principal (`server/AGENTS.md` → *Scheduler*).

**The frontend never holds a secret.** No API keys, M2M credentials, or database
connection strings in `src/`. If an integration needs a secret, static
credential, or DB access, it gets a backend endpoint in `server/routes/` and the
browser talks only to that. Client-side integration is acceptable only for
embeds that manage their own session securely (e.g. a Tableau iframe).

**Don't hand-write widgets into the repo.** Widget TSX is authored in Widget
Studio and persisted to the `widgets` table. The generation contract the LLM and
the browser runtime must both satisfy is `server/routes/agent_instructions.md`
— treat that file as the source of truth for what widget code may contain.

**Every user-visible change updates `RELEASE_NOTES.md`, in the same commit.**
That file is bundled and rendered in the app under Resources → Release Notes, so
it is the only changelog users ever see; a separate "docs pass" never happens.
Newest release on top, `## <version> — <YYYY-MM-DD>`, bullets grouped under
Added / Changed / Fixed, written in terms of what someone can now do rather than
what you edited. Keep each bullet to a bold lead plus one short sentence; the
full conventions live in the comment at the top of the file. Add to the existing
top block if it is unreleased, otherwise start a new one. Skip it only for
changes nobody using the app could notice — refactors, tests, comments.

**Changing how the app behaves updates the agent's copy of the docs too.** Users
ask the in-app assistant how things work, and it answers from
`server/services/app_guide.md` (plus the primer in `services/app_help.py`), which
nothing validates against reality. Rename a button or change who may publish a
widget and you edit three files: `src/pages/guide/sections/*.tsx` for humans (one file per page; `UserGuidePage.tsx` is only the shell),
`app_guide.md` for the agent, `RELEASE_NOTES.md` for the changelog.

## Environments and the database model

Only one kind of "environment" is left: the **physical** one
(`APP_ENVIRONMENT`, bundle target), meaning which Databricks App this is
(`local` / `dev` / `stage` / `prod`). Our Dev app is a real Dev deploy, and
content moves between deploys with Data Migration snapshots.

There used to be a second kind, the in-app **Workspace** (Dev / Test / Prod
schemas switched from the sidebar, with promotion copying between them). Drafts
and per-object sharing replaced it, so each deployment now has:

- **One content schema**, chosen by `APP_CONTENT_ENV` (default `prod`, because
  that schema already held what users saw and a rollback to the old code reads it
  as Prod). Widgets, views, agents and `object_drafts` live here.
- **The settings schema**, chosen by `APP_SETTINGS_ENV` (default `dev`, where the
  deployment-global tables always lived). `app_settings`, `object_permissions`,
  `app_admins`, `known_principals` and `cutover_log` live here, and so does the
  retired `role_mappings`, which nothing writes any more but the access
  migration still reads.

Routes still accept an `env` parameter, because older clients, saved links and
stored widget code send one, but `get_db_connection` maps any of `dev` / `test`
/ `prod` to the content schema. Only `physical=True` addresses the schema a name
really denotes: the settings store, and the one-time consolidation that reads the
retired Dev and Test schemas. Startup initializes just those two stores:

```python
stores = list(dict.fromkeys((content_env(), settings_env())))
for _env in stores:
    init_db(_env)
```

and then runs the one-time moves in order — consolidation (Prod becomes
published, newer Dev/Test work becomes drafts), then the access migration (role
mappings become access lists and Administrators) — so the second sees every
object the first brought over. Each records its outcome in `cutover_log`
(done / skipped / failed) for the Admin Panel rather than raising, for the same
reason `init_db` doesn't. A logged step never runs again on restart, failures
included, so a failure that repeats doesn't cost every startup the same work;
the Admin Panel's Retry is the only way to rerun one. See `server/AGENTS.md` →
*The one-time move to sharing*.

Two generations of storage layout exist, and they encode `env` in *different
places* — this has already caused an incident where widgets appeared to vanish:

- **Legacy instance `command-center`**: no injected `PGDATABASE`, so the code
  synthesized a per-env **database** (`command-center-dev` / `-test` / `-prod`)
  and never pinned a schema. Data sits in **`public`**.
- **Bundle-managed instances `command-center-<environment>-v1`**: Databricks Apps
  injects `PGDATABASE=databricks_postgres`, which is used verbatim *and* is the
  condition that enables schema pinning. Environment becomes the **schema**
  (`dev` / `test` / `prod`).

`APP_DB_SCHEMA` overrides schema selection (e.g. `public`) so a deployment whose
data predates the split can be pointed back at it without migrating.

**Before deploying `stage` or `prod`, check whether
`command-center-<env>-v1` already exists.** If it doesn't, the bundle creates a
fresh empty instance and that environment's widgets will look deleted — the data
is still in the legacy instance, just unreferenced. Note also that both the
`enterprise-dev` and `supply-dev` targets set `environment: "dev"`, so they
share one instance.

Schema DDL is idempotent (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT
EXISTS`) and serialized across uvicorn workers with a Postgres advisory lock,
because concurrent DDL can raise `duplicate key` / `tuple concurrently updated`.
An unhandled exception during startup takes down the whole app with "Child
process failed to start, stopping the parent process", which is why `init_db`
failures are caught and logged instead of raised.

## Configuration

`databricks.yml` is authoritative for deployed configuration except the start
command, which lives in `app.yaml`; `.env` covers local development (`dev.sh`
sources it). Don't source `.env` into a shell you deploy or run the CLI from:
its `DATABRICKS_HOST`, service-principal credentials and `PG*` variables
override the CLI profile, so commands reach the wrong workspace or database.
`env -i HOME="$HOME" PATH="$PATH" databricks …` runs one cleanly. The split is deliberate: the bundle's `config:` block reaches the
app only through `databricks bundle run`, while a restart the platform does by
itself (patching, maintenance) reads `app.yaml`. So the command must not depend
on anything the bundle sets, and the bundle must not set a `command:` of its
own, which would override `app.yaml` on bundle runs and let the two drift. The bundle root is set once, at the
top of that file, under the deploying identity's home folder. Don't give a
target a `root_path` under `/Workspace/Shared`: every workspace user can write
there, and the root holds the code the app runs. Moving the root also leaves the
bundle's deployment state behind, so the next deploy to an existing target
needs `databricks bundle deployment bind` for the app and the database instance. Bundle variables let a target override
warehouse, app name, permissions, and Lakebase wiring without duplicating the
resource block.

Not everything is env-only any more: the model each LLM caller uses and the chat
agent's step/token caps are rows in `app_settings`, edited from Admin Panel →
Settings, with the env vars below as fallbacks (**row > env var > built-in
default**). See `server/AGENTS.md` → *Deployment settings*, and don't add a new env
var for something an admin should be able to change without a redeploy.

Frequently relevant env vars: `DATABRICKS_HOST` / `DATABRICKS_CLIENT_ID` /
`DATABRICKS_CLIENT_SECRET` (SP auth), `SQL_WAREHOUSE_ID`, `APP_DB_SCHEMA`,
`LAKEBASE_INSTANCE_NAME`, `AGENT_LOCAL_RUNTIME` (default `true` — in-process
agent; `false` forwards to the external consolidated agent at
`CONSOLIDATED_AGENT_URL`), the `AGENT_RUNTIME_*` family (model, auth mode, step
cap, Genie polling), the `AGENT_STUDIO_*` family (authoring model, MCP servers,
sandbox limits), `APP_CONTENT_ENV` (the one content schema, default `prod`),
`APP_SETTINGS_ENV` (the schema holding `app_settings` and the access tables,
default `dev`), `APP_BRAND` (the brand name older widgets
use in colour classes, from `var.brand`; `brand` here, a customer's own name in
their copy — see `src/AGENTS.md`), and `DISABLE_PERMISSION_CHECKS`.

`DISABLE_PERMISSION_CHECKS=true` is a **temporary demo kill-switch that makes
every signed-in user an app Administrator** (MANAGE on everything). It defaults
to `false` (`var.disable_permission_checks` in `databricks.yml`) and no target
turns it on, but a demo deploy can. Don't build logic that assumes it's off, and
don't quietly leave it on when hardening.

## Known documentation drift

`README.md` is the product/ops manual and is broadly right about intent, but a
few specifics have rotted. Trust the code over the docs here:

- The custom-widget template imports `from server.auth import get_current_user,
  get_obo_token`. No such module. Auth dependencies live in
  `server/middleware/auth.py` as `get_user_token`, `get_db_client`,
  `get_db_client_for_jobs`, `get_db_client_sp`, `require_auth`.
- It describes `server/routes/custom_widgets/` as a directory that's
  dynamically scanned for routers. Reality: `server/routes/custom_widgets.py`,
  a single module explicitly mounted in `main.py`. New routers must be
  registered there by hand.
- It documents the backend on port 8000 (as does `.env.example`, which then sets
  `AGENT_BASE_URL` to 8001). Actual backend port is 8001.
- The repo-structure block shows a `client/` prefix and `src/widgets/`; the real
  tree is `src/` at the root with no widgets directory.

`.claude/project_context.md` is an earlier AI-context file with overlapping
content and a couple of stale "known bugs". Prefer these AGENTS.md files; update
that one only if you're already working in it.

## Conventions

Match surrounding style rather than importing your own. Comments in this
codebase are used to explain *why* — particularly the non-obvious platform
constraints (advisory locks, OBO vs SP, Genie's polling contract). That's a
deliberate pattern worth continuing; skip comments that merely restate code.

Branching: one maintainer, so work lands on `main` directly — there is no
`develop` branch. A change large enough to want review can still go through a
short-lived branch and a PR into `main`. External contributors fork and PR
into `main`.
