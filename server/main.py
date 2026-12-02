import os
import logging
from pathlib import Path
from fastapi import FastAPI, Request

# Configure logging
logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(name)s - %(levelname)s - %(message)s')

from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.base import BaseHTTPMiddleware
from middleware.auth import AuthMiddleware
from services.databricks_service import db_service
from routes import widgets, actions, genie, sql_query, n8n, tableau, roles
from routes import databricks_jobs as jobs_router
from database import init_db

# Support for running behind a proxy
class ProxyHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        # Handle X-Forwarded headers
        forwarded_proto = request.headers.get("x-forwarded-proto")
        forwarded_host = request.headers.get("x-forwarded-host")
        forwarded_prefix = request.headers.get("x-forwarded-prefix", "")
       
        # Update scope if behind proxy
        if forwarded_proto:
            request.scope["scheme"] = forwarded_proto
        if forwarded_host:
            request.scope["server"] = (forwarded_host, 80)
            
        response = await call_next(request)
        return response

# Interactive API docs are a development tool, and they publish the whole route
# surface — every path, body shape and parameter — to anyone who can reach the
# app. Useful locally and in dev, an unnecessary map of the attack surface in a
# deployment users are on.
#
# An unset APP_ENVIRONMENT is deliberately NOT treated as "safe to expose": a
# deployment that forgot to set it would otherwise publish its own docs. It is
# only unset on a developer machine, and `.env` there carries DEV_MODE=true, so
# that is what re-enables them locally without loosening anything deployed.
from config.settings import get_app_environment

_APP_ENVIRONMENT = get_app_environment()
_EXPOSE_API_DOCS = _APP_ENVIRONMENT in ("local", "dev") or (
    not _APP_ENVIRONMENT and os.environ.get("DEV_MODE", "").strip().lower() == "true"
)

app = FastAPI(
    title="Enterprise Command Center",
    docs_url="/api/docs" if _EXPOSE_API_DOCS else None,
    redoc_url="/api/redoc" if _EXPOSE_API_DOCS else None,
    openapi_url="/api/openapi.json" if _EXPOSE_API_DOCS else None,
)

@app.on_event("startup")
async def startup_event():
    # Sync route handlers (e.g. the blocking Databricks SDK calls in the SQL,
    # Genie, and jobs routers) run in Starlette's anyio thread pool. The default
    # cap is 40 threads; raise it so a burst of dashboard widgets each firing a
    # blocking SQL/Genie call doesn't queue behind one another (and so they never
    # contend with the agent's async SSE proxying, which stays on the event loop).
    try:
        from anyio import to_thread
        to_thread.current_default_thread_limiter().total_tokens = 64
    except Exception as e:  # noqa: BLE001
        logging.warning(f"Could not raise anyio thread-pool limit: {e}")

    # Schema init is idempotent and serialized across workers via an advisory
    # lock (see database.init_db). Guard each call so a transient DB hiccup in
    # one worker logs an error instead of failing startup — a failed worker makes
    # uvicorn stop the ENTIRE app ("Child process failed to start, stopping the
    # parent process"), which is far worse than one worker skipping a no-op init
    # the other worker already completed.
    #
    # One content store now, not a schema per Dev/Test/Prod workspace; the
    # settings schema is still its own, and is where access lists live.
    from database import content_env
    from services.settings_store import settings_env

    stores = list(dict.fromkeys((content_env(), settings_env())))
    for _env in stores:
        try:
            init_db(_env)
        except Exception as e:  # noqa: BLE001
            logging.error(f"init_db({_env}) failed during startup: {e}", exc_info=True)

    # The move to sharing and drafts, done once per deployment: fold the old
    # Dev/Test workspaces into drafts, then turn role mappings into access lists.
    # In that order, so the second finds every object the first brought over.
    # Each records what it did (or why it failed) for the Admin Panel instead of
    # raising, for the same reason init_db doesn't.
    from services import access_migration, consolidation

    for _step in (consolidation, access_migration):
        try:
            _step.run_once()
        except Exception as e:  # noqa: BLE001
            logging.error(f"{_step.__name__} failed during startup: {e}", exc_info=True)

    # Leave a few connections open per environment so the first page load doesn't
    # pay for handshakes. It fires around ten API calls at once, and each one that
    # finds the pool empty opens its own connection — which is the cost pooling
    # exists to avoid, just moved to whoever arrives first. Opened in parallel so
    # startup waits for one handshake rather than nine. init_db above already
    # cached the credentials, so this is only the connect itself.
    import concurrent.futures
    from database import get_db_connection

    warm = max(0, int(os.environ.get("LAKEBASE_POOL_WARM", "3")))
    if warm:
        # Every connection is held until they are all open, then released
        # together: releasing as we go would just hand the same one back.
        def _open(env: str):
            try:
                return get_db_connection(env)
            except Exception as e:  # noqa: BLE001
                logging.warning(f"Could not warm the {env} connection pool: {e}")
                return None

        wanted = [env for env in stores for _ in range(warm)]
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(wanted)) as pool:
            for conn in list(pool.map(_open, wanted)):
                if conn is not None:
                    conn.close()

    # Everything that runs on a timer, and every optional feature's setup check,
    # registered here so each list is in one place (services/background.py,
    # services/capabilities.py). Neither register() nor start() raises.
    from services import background, capabilities  # noqa: F401

    from services import activity_feed
    background.register("activity_retention", activity_feed.PURGE_EVERY_SECONDS, activity_feed.retention_job)

    from services import email_service
    capabilities.register("email", "Email", email_service.capability)

    # Links from other apps that open Widget Studio with a request filled in;
    # off until an admin turns them on (services/studio_links.py).
    from services import studio_links
    capabilities.register("studio_links", "Widget Studio links from other apps", studio_links.capability)

    # Scheduling: the token vault (services/token_vault.py) and the scheduler that
    # runs as each owner through it (services/scheduler.py). Guarded because anything
    # raised here stops the whole app, and a broken vault should cost scheduling only.
    try:
        from services import scheduler, token_vault

        capabilities.register("scheduling", "Scheduling", scheduler.capability)
        background.register("oauth_pending_purge", 3600, token_vault.purge_pending)
        background.register("scheduler", scheduler.TICK_SECONDS, scheduler.tick)
        background.register("schedule_reconnect", scheduler.RECONNECT_SECONDS, scheduler.resume_reconnected)
        background.register("schedule_reminders", scheduler.REMINDER_SECONDS, scheduler.send_reminders)
    except Exception as e:  # noqa: BLE001
        logging.error(f"Could not register scheduling: {e}", exc_info=True)

    # Discover's view catalog and usage signals (services/view_catalog.py,
    # services/view_signals.py).
    from services import view_catalog, view_signals
    background.register("discover.catalog", 10, view_catalog.sync_job)
    background.register("discover.embeddings", 30, view_catalog.embed_job)
    background.register("discover.stats", 15 * 60, view_signals.rollup_job)
    background.register("discover.prune", 6 * 60 * 60, view_signals.prune_job)
    capabilities.register("search", "View search", view_catalog.capability_check)

    # Archiving views and widgets nobody uses (services/content_archive.py).
    from services import content_archive
    background.register("archive.sweep", content_archive.EVERY_SECONDS, content_archive.sweep_job)

    background.start()


@app.on_event("shutdown")
async def shutdown_event():
    # Cleanly close the shared HTTP client used by the agent proxy.
    try:
        from routes.agent_proxy import close_http_client
        await close_http_client()
    except Exception as e:  # noqa: BLE001
        logging.warning(f"Error closing agent HTTP client: {e}")

    try:
        import db_pool
        db_pool.close_all()
    except Exception as e:  # noqa: BLE001
        logging.warning(f"Error closing the database connection pool: {e}")

# Add proxy headers middleware first
app.add_middleware(ProxyHeadersMiddleware)

# Add authentication middleware to extract user tokens
app.add_middleware(AuthMiddleware)

# CORS for local development
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Hosts widget code is allowed to reach. Kept in step with ALLOWED_SCRIPT_HOSTS in
# `src/hooks/useScript.ts` and ALLOWED_HOSTS in `services/widget_safety.py`: the
# runtime refuses to load an off-list script, publishing refuses to store one, and
# this stops the browser fetching one if both are somehow bypassed. The Databricks
# Apps an admin lists (`widget_app_hosts`) are added to `connect-src` only — never
# `script-src` — and only as exact hosts: a `*.databricksapps.com` wildcard would
# admit an app any Databricks customer can create. A whole-workspace entry
# (`*-<id>.…`) has no CSP form and is left out; see `csp_app_hosts`.
_CDN_HOSTS = (
    "https://cdn.jsdelivr.net",
    "https://code.highcharts.com",
    "https://unpkg.com",
    "https://cdnjs.cloudflare.com",
)

# Widget TSX is compiled by Babel and evaluated in the page, so 'unsafe-eval' is
# load-bearing here rather than an oversight — remove it and no custom widget
# renders at all. That is the trade this app makes, and the reason the other two
# controls above exist: if arbitrary code is going to run, the useful question is
# not "can it run" but "where can it send what it read". `connect-src` is the
# answer to that, and it is the directive to be most careful about relaxing.
def _content_security_policy(app_hosts) -> str:
    connect = _CDN_HOSTS + tuple(f"https://{host}" for host in app_hosts)
    return "; ".join([
        "default-src 'self'",
        "script-src 'self' 'unsafe-eval' " + " ".join(_CDN_HOSTS),
        # react-grid-layout and the charting libraries set style attributes directly.
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https:",
        "font-src 'self' data:",
        "connect-src 'self' " + " ".join(connect),
        # Embeds (a Tableau dashboard, for example) are a documented capability, and
        # they authenticate themselves rather than borrowing this app's session.
        "frame-src 'self' https:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'self'",
    ])


@app.middleware("http")
async def content_security_policy(request: Request, call_next):
    """Attach the CSP, enforcing unless an admin has switched to report-only.

    The escape hatch exists because a CSP that breaks the dashboard is worse than
    one that is slightly loose: an admin can downgrade to Report-Only, see what
    the console complains about, and report it rather than having to redeploy.
    Never let a settings lookup failure drop the header — falling back to
    enforcing is the safe direction.
    """
    response = await call_next(request)
    try:
        from services.settings_store import get_bool_setting

        enforce = get_bool_setting("enforce_content_security_policy")
    except Exception:  # noqa: BLE001
        enforce = True
    try:
        from services.widget_safety import csp_app_hosts

        app_hosts = csp_app_hosts()
    except Exception:  # noqa: BLE001
        app_hosts = []
    header = "Content-Security-Policy" if enforce else "Content-Security-Policy-Report-Only"
    response.headers.setdefault(header, _content_security_policy(app_hosts))
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    return response


# Middleware to log all requests
@app.middleware("http")
async def log_requests(request: Request, call_next):
    print(f"\n=== Incoming Request ===")
    print(f"Method: {request.method}")
    print(f"Path: {request.url.path}")
    
    response = await call_next(request)
   
    print(f"Response status: {response.status_code}")
    print(f"=== End Request ===\n")
    return response

# Health check endpoints
@app.get("/health")
@app.get("/api/health")
async def health_check():
    # `environment` rides along here rather than on its own route because the SPA
    # needs it before auth resolves (it labels the browser tab) and this is the
    # one endpoint that answers unauthenticated.
    from config.settings import get_app_brand, get_app_environment
    import db_pool
    return {
        "status": "healthy",
        "service": "Enterprise Command Center",
        "environment": get_app_environment(),
        # Needed before any widget compiles; see config.settings.get_app_brand.
        "brand": get_app_brand(),
        # Per worker, so a deployment's totals are these times the worker count.
        # `reused` far exceeding `opened` is the pool doing its job; a climbing
        # `overflow` means requests are outrunning LAKEBASE_POOL_MAX_SIZE.
        "db_pool": db_pool.stats(),
    }

# Debug endpoint
@app.get("/debug")
async def debug_info(request: Request):
    return {
        "path": request.url.path,
        "headers": dict(request.headers),
        "method": request.method
    }

# Metrics endpoint
@app.get("/metrics")
async def metrics():
    return Response(content="# No metrics yet\n", media_type="text/plain")

# Include routers
app.include_router(widgets.router) # Prefix /api/widgets in widgets.py
app.include_router(actions.router) # Prefix /api/actions in actions.py
app.include_router(genie.router, prefix="/api/genie", tags=["genie"])
app.include_router(sql_query.router, prefix="/api/sql", tags=["sql"])
app.include_router(jobs_router.router, prefix="/api/jobs", tags=["jobs"])
app.include_router(n8n.router, prefix="/api", tags=["n8n"])
app.include_router(tableau.router, prefix="/api", tags=["tableau"])
app.include_router(roles.router, prefix="/api/roles", tags=["roles"])

from routes import custom_widgets
from routes import widget_studio
from routes import agent_studio_profiles
from routes import agent_proxy
from routes import apps
from routes import sharing
from routes import cutover
from routes import databricks_api
from routes import taxonomy
from routes import app_settings
from routes import conversations
from routes import chat_uploads
from routes import data_migration
from routes import capabilities as capabilities_routes
from routes import activity as activity_routes
from routes import discover
from routes import email as email_routes
from routes import oauth
from routes import schedules
from routes import studio_links as studio_links_routes
app.include_router(custom_widgets.router, prefix="/api/widgets", tags=["custom_widgets"])
app.include_router(widget_studio.router, prefix="/api/agent/widget", tags=["widget_studio"])
app.include_router(agent_studio_profiles.router, prefix="/api/agent/studio", tags=["agent_studio_profiles"])
app.include_router(agent_proxy.router, prefix="/api/agent", tags=["agent_proxy"])
app.include_router(apps.router, prefix="/api/apps", tags=["apps"])
# Before sharing: its /{object_type}/{object_id} would otherwise claim /migration/report.
app.include_router(cutover.router, prefix="/api/sharing/migration", tags=["sharing"])
app.include_router(sharing.router, prefix="/api/sharing", tags=["sharing"])
app.include_router(databricks_api.router, prefix="/api/databricks", tags=["databricks_api"])
app.include_router(taxonomy.router, prefix="/api/taxonomy", tags=["taxonomy"])
app.include_router(app_settings.router, prefix="/api/settings", tags=["app_settings"])
# Mounted under /api/agent alongside the chat route, since uploads only exist to
# be read by a conversation.
app.include_router(chat_uploads.router, prefix="/api/agent/uploads", tags=["chat_uploads"])
app.include_router(conversations.router, prefix="/api/conversations", tags=["conversations"])
app.include_router(data_migration.router, prefix="/api/migration", tags=["data_migration"])
app.include_router(capabilities_routes.router, prefix="/api/capabilities", tags=["capabilities"])
app.include_router(activity_routes.router, prefix="/api/activity", tags=["activity"])
app.include_router(email_routes.router, prefix="/api/email", tags=["email"])
app.include_router(oauth.router, prefix="/api/oauth", tags=["oauth"])
app.include_router(schedules.router, prefix="/api/schedules", tags=["schedules"])
app.include_router(discover.router, prefix="/api/discover", tags=["discover"])
app.include_router(studio_links_routes.router, prefix="/api/studio-links", tags=["studio_links"])


# Serve Frontend
base_dir = Path(__file__).resolve().parent.parent
client_dist_path = base_dir / "dist"

# Mount static files for assets
if client_dist_path.exists():
    assets_path = client_dist_path / "assets"
    if assets_path.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_path)), name="assets")

# Catch-all route for SPA - must be last
@app.get("/{full_path:path}")
async def serve_spa(full_path: str, request: Request):
    # Don't serve files for API routes
    if full_path.startswith("api/"):
        return JSONResponse({"error": "Not found"}, status_code=404)
   
    if not client_dist_path.exists():
        return JSONResponse({
            "message": "Frontend not built. Please run `npm run build` and restart.",
            "expected_path": str(client_dist_path)
        }, status_code=503)
   
    # Try to serve the specific file if it exists
    if full_path:
        file_path = client_dist_path / full_path
        if file_path.is_file():
            return FileResponse(file_path)
   
    # Otherwise serve index.html for SPA routing
    index_path = client_dist_path / "index.html"
    if index_path.exists():
        return FileResponse(index_path)
    else:
        return JSONResponse({"error": "Frontend not found"}, status_code=404)


