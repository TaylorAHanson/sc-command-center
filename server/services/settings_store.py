"""Deployment-wide settings an admin can change without a redeploy.

Which serving endpoint each agent calls used to be reachable only through the
bundle's env vars, so trying a different model meant editing `databricks.yml` and
redeploying. These live in the `app_settings` table instead, with the env var kept
as the fallback:

    database row  >  env var  >  built-in default

so an untouched deployment behaves exactly as it did before, and clearing a
setting in the UI (saving it blank) deletes the row and hands control back to the
env var rather than pinning an empty value.

Two deliberate simplifications:

  * **Settings are global, not per-environment.** Every other table in this app is
    scoped per env (dev/test/prod schemas), but "which model does the chat use" is
    a property of the deployment, not of the data it is addressing. All reads and
    writes therefore use one env — `APP_SETTINGS_ENV`, default `dev` — regardless
    of the `env` a request is otherwise working in.
  * **Reads are cached for a few seconds.** The chat runtime resolves settings on
    every turn and must not add a database round trip to each one. A save
    invalidates this process's cache immediately; with multiple uvicorn workers,
    other workers pick the change up within the TTL.
"""

from __future__ import annotations

import logging
import os
import re
import threading
import time
from typing import Any, Dict, List, NamedTuple, Optional, Tuple

logger = logging.getLogger(__name__)

_CACHE_TTL_SECONDS = 15.0


GENIE_ONE_SERVER = "/ai-gateway/mcp-services/system.ai.genie_one_mcp"


class Spec(NamedTuple):
    """One setting: where it falls back to, and what a valid value looks like."""
    env: str
    default: str
    kind: str  # "endpoint" | "int" | "json" | "bool" | "hosts" | "mcp_servers" | "choice"
    label: str
    help: str
    minimum: Optional[int] = None
    maximum: Optional[int] = None
    # Which card the Settings page shows this under. Add a group here and the UI
    # picks it up; it renders whatever the backend describes rather than holding its
    # own list of settings.
    group: str = "limits"
    # The values a "choice" setting accepts, first one the default.
    choices: Tuple[str, ...] = ()


# Model settings are separate on purpose: the chat agent, the widget generator and
# the Agent Studio drafting assistant have genuinely different needs (a cheap fast
# model is fine for chat while widget generation wants a long output budget), and
# they were already three separate env vars.
SETTING_SPECS: Dict[str, Spec] = {
    "chat_model": Spec(
        env="AGENT_RUNTIME_MODEL",
        default="databricks-claude-sonnet-4-6",
        kind="endpoint",
        label="Chat agent model",
        help="Serving endpoint behind the assistant panel. An agent saved with its own model overrides this.",
        group="models",
    ),
    "widget_model": Spec(
        env="LLM_MODEL",
        default="databricks-claude-sonnet-4-6",
        kind="endpoint",
        label="Widget generation model",
        help="Writes widget code in Widget Studio. Favour a model with a large output budget.",
        group="models",
    ),
    "widget_helper_model": Spec(
        env="WIDGET_AGENT_HELPER_MODEL",
        # A small fast model is what makes these jobs cheap enough to run on a
        # request's critical path. They are asked not to reason (widget_studio._helper_params),
        # and a workspace that doesn't serve this model falls back to
        # `widget_model` on its own, so the default is safe to ship everywhere.
        default="system.ai.gpt-6-luna",
        kind="endpoint",
        label="Widget helper model",
        help="Small model for Widget Studio's quick jobs: summarising a long conversation so far, and deciding whether to ask a clarifying question before a big build. Asked to answer without reasoning. If this workspace doesn't serve it, the widget generation model is used instead; enter that model's name here to use it deliberately.",
        group="models",
    ),
    "authoring_model": Spec(
        env="AGENT_STUDIO_LLM_MODEL",
        default="databricks-claude-sonnet-4-6",
        kind="endpoint",
        label="Agent authoring model",
        help="Drafts and reviews agents in Agent Studio.",
        group="models",
    ),
    "model_params": Spec(
        env="LLM_MODEL_PARAMS",
        default="",
        kind="json",
        # Models disagree about the optional parameters, and none of them are sent
        # unless something asks for them (see services/llm_params.py). A rejection
        # teaches the app what to stop sending on its own; this is for the opposite
        # case, a model that needs a parameter we would never send by default.
        label="Model parameter overrides",
        help='Optional, per model. JSON like {"gpt-5.6-luna": {"reasoning_effort": "medium"}}; use null to stop sending one, e.g. {"my-model": {"temperature": null}}. Parameters a model rejects are dropped automatically, so leave this empty unless a model needs something extra.',
        group="models",
    ),
    "chat_max_steps": Spec(
        env="AGENT_RUNTIME_MAX_STEPS",
        default="8",
        kind="int",
        label="Tool calls per turn",
        help="How many rounds of tool calls the chat agent may take before it must answer.",
        minimum=1,
        maximum=30,
    ),
    "chat_max_tokens": Spec(
        env="AGENT_RUNTIME_MAX_TOKENS",
        default="16000",
        kind="int",
        label="Response length limit (tokens)",
        # 16000 rather than a token-thrifty number: this is a ceiling, not a target,
        # so it costs nothing until an answer actually needs the room, and a low
        # ceiling truncates mid-sentence — worse, a reasoning model can spend the
        # whole budget thinking and return nothing. Models that cap lower are
        # clamped automatically (see agent_runtime._stream_completion).
        help="Ceiling on a single chat response. It costs nothing unless an answer needs the room; models that allow less are clamped automatically.",
        minimum=256,
        maximum=128000,
        group="chat",
    ),
    "chat_tool_timeout": Spec(
        env="AGENT_RUNTIME_TOOL_TIMEOUT",
        default="90",
        kind="int",
        label="Tool call timeout (seconds)",
        help="How long one tool call — a SQL query, an MCP call — may run before the agent is told it timed out and moves on.",
        minimum=5,
        maximum=600,
        group="chat",
    ),
    "chat_genie_timeout": Spec(
        env="AGENT_RUNTIME_GENIE_TIMEOUT",
        default="150",
        kind="int",
        label="Genie query timeout (seconds)",
        help="Genie answers are polled until this elapses. Longer suits large warehouses; the agent explains the timeout rather than inventing an answer.",
        minimum=10,
        maximum=900,
        group="chat",
    ),
    "widget_max_tokens": Spec(
        env="WIDGET_AGENT_MAX_TOKENS",
        default="16000",
        kind="int",
        label="Widget response length limit (tokens)",
        help="Ceiling on one Widget Studio reply. A cut-off reply is continued automatically, so raising this mainly saves round trips.",
        minimum=1000,
        maximum=128000,
        group="widget",
    ),
    "widget_timeout": Spec(
        env="WIDGET_AGENT_TIMEOUT",
        default="300",
        kind="int",
        label="Widget generation timeout (seconds)",
        help="How long one Widget Studio request may take before it gives up. Large widgets need longer; the studio waits as long as this allows and keeps whatever was applied.",
        minimum=30,
        maximum=1800,
        group="widget",
    ),
    "authoring_max_tokens": Spec(
        env="AGENT_STUDIO_MAX_TOKENS",
        default="16000",
        kind="int",
        label="Agent Studio response length limit (tokens)",
        help="Ceiling on one Agent Studio draft. The draft is a single JSON object holding every skill, so a low ceiling truncates it mid-string and the draft fails to parse.",
        minimum=1000,
        maximum=128000,
        group="widget",
    ),
    # --- Data reach -------------------------------------------------------
    # Switches, not limits: they decide whether the assistant can reach workspace
    # data at all. A deployment handling classified data can turn the data tools
    # off and keep an assistant that still answers questions about the app itself.
    # Genie matters most: Unity Catalog's request-context policies can restrict
    # what an OAuth application reads on a user's behalf, but they do not identify
    # Genie, so this switch is the only way to keep the agent away from a Genie
    # space that reaches classified tables.
    "enable_genie_tool": Spec(
        env="AGENT_TOOLS_ENABLE_GENIE",
        default="true",
        kind="bool",
        label="Allow the assistant to query Genie",
        help="Off removes every Genie tool from the assistant, and Genie research from Widget Studio and Agent Studio. Turn it off where Genie spaces can reach data the assistant must not read — Unity Catalog policies that restrict other agents cannot restrict Genie.",
        group="tools",
    ),
    "enable_sql_tool": Spec(
        env="AGENT_TOOLS_ENABLE_SQL",
        default="true",
        kind="bool",
        label="Allow the assistant to run SQL",
        help="Off removes the SQL and Unity Catalog tools from the assistant, and SQL research from Widget Studio and Agent Studio. Widgets themselves are unaffected, and so are Agent Studio's schema checks.",
        group="tools",
    ),
    "conversation_retention_days": Spec(
        env="CONVERSATION_RETENTION_DAYS",
        # 0, not a number, because picking one for every deployment would be
        # guessing: chats are the record of what people asked the data, and how
        # long that may be kept is a policy question, not an engineering default.
        default="0",
        kind="int",
        label="Delete conversations after (days)",
        help="Chats untouched for this long are deleted, with their attached files. 0 keeps them indefinitely. Applies to everyone; users can always delete their own from the chat drawer.",
        minimum=0,
        maximum=3650,
        group="privacy",
    ),
    "activity_retention_days": Spec(
        env="ACTIVITY_RETENTION_DAYS",
        # A year answers "who published or shared this, and when" across a full
        # cycle of quarterly reviews. The log is metadata only, so keeping it that
        # long holds nobody's work; a deployment with a stricter policy lowers it.
        default="365",
        kind="int",
        label="Delete activity events after (days)",
        help="The Activity tab's events older than this are deleted by an hourly job. 0 keeps them indefinitely. Approved widget actions, in Action Logs, are kept regardless.",
        minimum=0,
        maximum=3650,
        group="privacy",
    ),
    "archive_unused_days": Spec(
        env="ARCHIVE_UNUSED_DAYS",
        # Two months spans a quarter-end a monthly view is opened for. The count
        # starts when archiving is first switched on, never earlier, so a first
        # deploy archives nothing for this long.
        default="60",
        kind="int",
        label="Archive views and widgets unused for (days)",
        help="Published views and widgets nobody has opened, added, run, saved or published for this long are archived by an hourly job: out of Discover, the sidebar and the Widget Library, never deleted, and restorable by their managers. A widget stays while any live view shows it. The count starts when this is first switched on. 0 turns it off.",
        minimum=0,
        maximum=3650,
        group="content",
    ),
    "send_dashboard_context": Spec(
        env="AGENT_SEND_DASHBOARD_CONTEXT",
        default="true",
        kind="bool",
        label="Tell the assistant what is on screen",
        help="On, each question carries a summary of the current dashboard — widget names, titles and configuration — so the assistant can answer about what the user is looking at. Off, it sees only the question, which suits deployments where widget configuration is itself sensitive.",
        group="privacy",
    ),
    "enforce_content_security_policy": Spec(
        env="ENFORCE_CSP",
        default="true",
        kind="bool",
        label="Enforce the Content Security Policy",
        help="On, the browser blocks widget code from loading scripts or sending data anywhere except this app, the approved CDNs, and the Databricks Apps listed below. Turn it off only to diagnose a widget that has stopped working — it downgrades the policy to report-only, so violations are logged in the browser console instead of blocked.",
        group="tools",
    ),
    "widget_app_hosts": Spec(
        env="WIDGET_APP_HOSTS",
        # Empty, and exact hosts rather than a wildcard: databricksapps.com is
        # shared by every Databricks customer, so `*.databricksapps.com` would let
        # widget code send what it read to an app anyone can create. Each entry
        # also goes into the CSP header, which is why entries are re-checked on
        # read (`get_host_list_setting`), not only on save.
        default="",
        kind="hosts",
        label="Databricks Apps widgets may embed or call",
        help="One per line: an app, e.g. my-app-1234567890.aws.databricksapps.com (pasting its URL works too), or every app in a workspace, e.g. *-1234567890.aws.databricksapps.com. Widgets may embed these in an iframe; fetching from one needs that app listed by name. Saving a widget that names any other Databricks App is refused.",
        group="tools",
    ),
    # Off by default: a link from another app opening Widget Studio is a new way in,
    # and a deployment turns it on once it knows which app will send them
    # (services/studio_links.py, src/studioLink.ts).
    "studio_links_enabled": Spec(
        env="STUDIO_LINKS_ENABLED",
        default="false",
        kind="bool",
        label="Open Widget Studio from other apps' links",
        help="On, a data catalog app's Create widget in Command Center button opens Widget Studio with a request about that table, view or metric view already in the message box. Nothing is sent until the person reads it and presses send, and the studio reads the data as them.",
        group="tools",
    ),
    "studio_link_back_hosts": Spec(
        env="STUDIO_LINK_BACK_HOSTS",
        # Empty: a link may name any page as its way back, so the studio offers one
        # only to apps an admin has listed, never to wherever a link points.
        default="",
        kind="hosts",
        label="Apps whose links may offer a way back",
        help="One per line, as for the list above. When a link from one of these apps opens Widget Studio, the studio shows a View in link back to the page it came from. Links from anywhere else still open the studio, without the back link. List only the catalog app for this deployment's own environment.",
        group="tools",
    ),
    "mcp_servers": Spec(
        env="AGENT_STUDIO_MCP_SERVERS",
        # SQL plus Genie One (agent_runtime.GENIE_ONE_PATH; a test keeps the two in
        # step). Entries are workspace paths only when set here — each server is
        # sent the signed-in user's token, so `parse_mcp_server` refuses anything
        # that would carry it off the workspace.
        default=f"/api/2.0/mcp/sql\n{GENIE_ONE_SERVER}",
        kind="mcp_servers",
        label="MCP servers agents can use",
        help="One per line: a built-in server by name, e.g. system.ai.atlassian for Jira and Confluence, or a path in this workspace such as /api/2.0/mcp/sql. The assistant uses every one, and Agent Studio lists their tools. Some, like Atlassian, need each person to sign in once under AI Gateway → MCPs.",
        group="tools",
    ),
    "require_certified_for_global_views": Spec(
        env="REQUIRE_CERTIFIED_FOR_GLOBAL_VIEWS",
        # The key keeps its old name because saved rows are found by it. Off by
        # default: certification is a deliberate review step, and switched on
        # before anyone has certified anything it would stop every shared view
        # from being published. Turn it on where "shared" is supposed to mean
        # "someone reviewed this".
        default="false",
        kind="bool",
        label="Shared views may only contain certified widgets",
        help="On, a view shared with anyone besides its owner can only be published while every widget in it is certified.",
        group="tools",
    ),
    "widget_query_max_rows": Spec(
        env="WIDGET_QUERY_MAX_ROWS",
        # A stop for a query that returns far more than anyone meant, not a size
        # anyone should design to: the browser struggles long before this, and
        # Widget Studio steers anything that big into paging in SQL.
        default="1000000",
        kind="int",
        label="Most rows one widget query can return",
        help="Ceiling for a widget that asks for every row of its query. A result past it arrives cut to this many and marked as partial, so the widget can say so.",
        minimum=1000,
        maximum=10000000,
    ),
    "enable_native_file_passthrough": Spec(
        env="AGENT_TOOLS_ENABLE_NATIVE_FILES",
        default="true",
        kind="bool",
        label="Send images and PDFs to the model directly",
        help="Off means attachments are only ever read through extraction tools, so no raw image or PDF is uploaded to the model. Scanned documents and screenshots stop working.",
        group="tools",
    ),
    # Scheduling (services/token_vault.py). The client id isn't a secret: a public
    # client has none, and it appears in every sign-in URL.
    "oauth_client_id": Spec(
        env="OAUTH_CLIENT_ID",
        default="",
        kind="text",
        label="OAuth client id",
        help="The client id of the custom OAuth app integration an account admin created for this app. Scheduled work runs as each person through it, and scheduling stays off until it is set. See User Guide → Settings & models → Set up scheduling.",
        group="scheduling",
    ),
    "oauth_refresh_ttl_days": Spec(
        env="OAUTH_REFRESH_TTL_DAYS",
        default="30",
        kind="int",
        label="Connection lifetime (days)",
        help="The refresh token lifetime set on that integration. Reminders to reconnect count from when each person connected, so keep the two the same.",
        minimum=1,
        maximum=90,
        group="scheduling",
    ),
    # services/scheduler.py. A schedule that keeps failing mails the same people
    # the same error every time it runs, so it stops itself and tells its owner.
    "schedule_max_failures": Spec(
        env="SCHEDULE_MAX_FAILURES",
        default="3",
        kind="int",
        label="Failures in a row before a schedule pauses",
        help="A schedule that fails this many runs in a row is paused and its owner emailed. Runs that wait for the owner to reconnect, or that the app itself couldn't start, don't count.",
        minimum=1,
        maximum=20,
        group="scheduling",
    ),
    "schedule_max_per_person": Spec(
        env="SCHEDULE_MAX_PER_PERSON",
        default="25",
        kind="int",
        label="Most schedules per person",
        help="Creating one more than this is refused. Schedules already over the limit keep running.",
        minimum=1,
        maximum=500,
        group="scheduling",
    ),
    # Email (services/email_service.py), adding kinds "email" (one address) and
    # "domains" (one entry per line). The AWS keys and region are deliberately
    # not here: they arrive as secret resources in the app's environment, and a
    # row in app_settings is readable by anyone with the database.
    "email_enabled": Spec(
        env="EMAIL_ENABLED",
        # On, because the From address and the AWS keys are what gate email and
        # both take an admin to supply; this is the switch to stop it again.
        default="true",
        kind="bool",
        label="Allow email",
        help="Off, nobody can send email from this app and Send buttons are disabled. On, people can send once a From address is set and the AWS keys are in place; the Setup card says what's missing.",
        group="email",
    ),
    "email_from_address": Spec(
        env="EMAIL_FROM_ADDRESS",
        default="",
        kind="email",
        label="From address",
        help="An address verified as a sender identity in Amazon SES (or on a verified domain), e.g. command-center@example.com. Every email comes from it, and replies go to the person who sent it.",
        group="email",
    ),
    "email_allowed_domains": Spec(
        env="EMAIL_ALLOWED_DOMAINS",
        # Empty means each sender's own domain: until an admin says otherwise, a
        # widget can't mail a view's numbers outside the organization.
        default="",
        kind="domains",
        label="Domains email may go to",
        help="One per line, e.g. example.com, or *.example.com for its subdomains. Empty means each person may only email addresses in their own domain.",
        group="email",
    ),
    "email_max_recipients": Spec(
        env="EMAIL_MAX_RECIPIENTS",
        default="10",
        kind="int",
        label="Most recipients per email",
        help="An email to more people than this is refused. Amazon SES allows at most 50.",
        minimum=1,
        maximum=50,
        group="email",
    ),
    "email_daily_limit": Spec(
        env="EMAIL_DAILY_LIMIT",
        default="50",
        kind="int",
        label="Most emails per person per day",
        help="Counted over the last 24 hours, whether sent from a widget or by a schedule the person owns.",
        minimum=1,
        maximum=1000,
        group="email",
    ),
    # Discover's search (services/view_catalog.py). Auto uses the best mode the
    # database supports; pinning one it can't do falls back and the Setup card
    # says so, so a wrong value here never breaks search.
    "search_mode": Spec(
        env="SEARCH_MODE",
        default="auto",
        kind="choice",
        label="Search mode",
        help="auto uses the best the database supports. basic is word and prefix matching; keyword ranks with BM25; hybrid adds meaning-based matches. Needs Lakebase Search for keyword and hybrid.",
        group="search",
        choices=("auto", "basic", "keyword", "hybrid"),
    ),
    "search_embedding_model": Spec(
        env="SEARCH_EMBEDDING_MODEL",
        default="databricks-gte-large-en",
        kind="endpoint",
        label="Search embedding model",
        help="Embeds view names and descriptions for hybrid search, signed by the app. Enter off to turn meaning-based search off. Changing it re-embeds every view.",
        group="search",
    ),
}

# Cards on the Settings page, in order. A group with no settings isn't rendered.
SETTING_GROUPS: List[Dict[str, str]] = [
    {"key": "models", "label": "Models"},
    {"key": "tools", "label": "What the assistant may reach"},
    {"key": "privacy", "label": "Retention and context"},
    {"key": "content", "label": "Unused content"},
    {"key": "chat", "label": "Chat agent limits"},
    {"key": "widget", "label": "Studio limits"},
    {"key": "search", "label": "Search"},
    {"key": "scheduling", "label": "Scheduling"},
    {"key": "email", "label": "Email"},
    {"key": "limits", "label": "Other limits"},
]

# The two OpenAI-compatible routes a Databricks workspace offers, and the naming
# each one accepts. They are not interchangeable: a `system.ai.…` name posted to
# `/serving-endpoints` comes back ENDPOINT_NOT_FOUND, which is exactly the kind of
# mismatch an admin picking a model from a list should never have to reason about.
SERVING_BASE_PATH = "/serving-endpoints"
AI_GATEWAY_BASE_PATH = "/ai-gateway/mlflow/v1"
AI_GATEWAY_PREFIX = "system.ai."


def base_path_for_model(model: str, env_var: str = "") -> str:
    """Which base path to call `model` on.

    Derived from the name — `system.ai.claude-opus-5` goes to the AI Gateway,
    `databricks-claude-opus-5` to the serving endpoint — so switching models in
    the Admin Panel can't leave a deployment pointed at the wrong route. An
    explicitly set env var still wins, for workspaces that front these with
    something custom.
    """
    if env_var:
        explicit = (os.environ.get(env_var) or "").strip()
        if explicit:
            return explicit if explicit.startswith("/") else "/" + explicit
    return AI_GATEWAY_BASE_PATH if model.strip().startswith(AI_GATEWAY_PREFIX) else SERVING_BASE_PATH


_lock = threading.Lock()
_cache: Dict[str, Any] = {"rows": {}, "at": 0.0, "loaded": False}


def settings_env() -> str:
    """The env whose schema holds the settings table (settings are global)."""
    return os.environ.get("APP_SETTINGS_ENV", "dev").strip() or "dev"


def _read_rows() -> Dict[str, str]:
    from database import get_db_connection

    conn = None
    try:
        conn = get_db_connection(settings_env(), physical=True)
        c = conn.cursor()
        c.execute("SELECT key, value FROM app_settings")
        return {row[0]: (row[1] or "") for row in c.fetchall()}
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:  # noqa: BLE001
                pass


def _rows(force: bool = False) -> Dict[str, str]:
    """Stored settings, cached. Never raises: a settings read failing must not
    take the chat down with it, so a failure falls back to env vars/defaults."""
    now = time.monotonic()
    with _lock:
        fresh = (now - float(_cache["at"])) < _CACHE_TTL_SECONDS
        if not force and _cache["loaded"] and fresh:
            return dict(_cache["rows"])

    try:
        rows = _read_rows()
    except Exception as exc:  # noqa: BLE001
        logger.warning("app_settings read failed, using env defaults: %s", exc)
        with _lock:
            # Keep serving the last good values rather than flapping to defaults.
            return dict(_cache["rows"]) if _cache["loaded"] else {}

    with _lock:
        _cache["rows"] = rows
        _cache["at"] = now
        _cache["loaded"] = True
    return dict(rows)


def invalidate() -> None:
    with _lock:
        _cache["at"] = 0.0


def get_setting(key: str) -> str:
    """Resolved string value: stored row, else env var, else built-in default."""
    spec = SETTING_SPECS[key]
    stored = (_rows().get(key) or "").strip()
    if stored:
        return stored
    return (os.environ.get(spec.env) or "").strip() or spec.default


_TRUTHY = ("1", "true", "yes", "on")
_FALSEY = ("0", "false", "no", "off")


def get_bool_setting(key: str) -> bool:
    """Resolved boolean, following the same row > env var > default chain.

    Anything unrecognised falls back to the built-in default rather than being
    read as false: these switches gate whether the assistant can reach data at
    all, and a typo silently disabling a tool looks exactly like a broken agent.
    """
    raw = get_setting(key).strip().lower()
    if raw in _TRUTHY:
        return True
    if raw in _FALSEY:
        return False
    return SETTING_SPECS[key].default.strip().lower() in _TRUTHY


APP_HOST_SUFFIX = ".databricksapps.com"
MAX_APP_HOSTS = 50
_HOST_LABEL = re.compile(r"^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$")
_WORKSPACE_ID = re.compile(r"^[0-9]{6,20}$")


def parse_app_host(entry: str) -> Tuple[str, Optional[str]]:
    """(host, error) for one entry of a `hosts` setting.

    Accepts a bare host or a pasted URL, or a whole workspace as
    `*-<workspace-id>.<region>.databricksapps.com`. An app's host is
    `<app-name>-<workspace-id>.<region>.databricksapps.com`, with the ID joined
    to the name inside the first label, so that is the only wildcard that can
    mean "this workspace" — `*.databricksapps.com` would mean every Databricks
    customer. The character checks are also what keep a stored value from
    injecting into the CSP header.
    """
    raw = (entry or "").strip()
    text = raw.lower()
    if "://" in text:
        text = text.split("://", 1)[1]
    text = text.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]
    if not text:
        return "", "Empty entry"
    if ":" in text:
        return "", f"{raw}: leave out the port"
    if not text.endswith(APP_HOST_SUFFIX) or len(text) == len(APP_HOST_SUFFIX):
        return "", f"{raw}: only Databricks App hosts (…{APP_HOST_SUFFIX}) may be listed"

    labels = text.split(".")
    if "*" in text:
        first = labels[0]
        if first == "*" and len(labels) > 1 and _WORKSPACE_ID.match(labels[1]):
            fixed = "*-" + ".".join(labels[1:])
            return "", (f"{raw}: an app's host joins the workspace ID to its name with a hyphen, "
                        f"so a whole workspace is {fixed}")
        if not (first.startswith("*-") and _WORKSPACE_ID.match(first[2:]) and "*" not in ".".join(labels[1:])):
            return "", (f"{raw}: the only wildcard allowed is a whole workspace, "
                        f"*-<workspace-id>.<region>{APP_HOST_SUFFIX}")
        labels = labels[1:]
    if not all(_HOST_LABEL.match(label) for label in labels):
        return "", f"{raw}: not a valid host name"
    return text, None


def _split_hosts(raw: str) -> List[str]:
    return [part for part in re.split(r"[\s,]+", raw or "") if part]


def get_host_list_setting(key: str) -> List[str]:
    """Valid hosts from a `hosts` setting, deduplicated. Never raises.

    Invalid entries are dropped rather than trusted: a row can arrive without
    passing `validate_value` (a data-migration import, a hand-edited table), and
    these values are written into a response header.
    """
    hosts: List[str] = []
    for part in _split_hosts(get_setting(key)):
        host, error = parse_app_host(part)
        if not error and host not in hosts:
            hosts.append(host)
    return hosts[:MAX_APP_HOSTS]


MCP_PATH_PREFIXES = ("/api/2.0/mcp/", "/ai-gateway/mcp-services/")
MAX_MCP_SERVERS = 30
_MCP_PATH = re.compile(r"^/[A-Za-z0-9._/-]+$")


def _workspace_hostname() -> str:
    from urllib.parse import urlparse

    host = (os.environ.get("DATABRICKS_HOST") or "").strip()
    if host and "://" not in host:
        host = "https://" + host
    return (urlparse(host).hostname or "").lower()


def parse_mcp_server(entry: str) -> Tuple[str, Optional[str]]:
    """(workspace path, error) for one entry of the `mcp_servers` setting.

    Every listed server is opened with the signed-in user's token, so an admin
    may only name servers on this workspace: a built-in AI Gateway server by name
    (`system.ai.atlassian`), a managed path, or a pasted URL on this workspace's
    host, which is reduced to its path. A custom MCP app is refused here: its
    host is shared by every Databricks customer, so naming one is a deployment
    decision (`AGENT_STUDIO_MCP_SERVERS`), not a form field.
    """
    from urllib.parse import urlparse

    raw = (entry or "").strip()
    text = raw
    if "://" in text:
        parsed = urlparse(text)
        host = (parsed.hostname or "").lower()
        own = _workspace_hostname()
        if host.endswith(APP_HOST_SUFFIX):
            return "", f"{raw}: a custom MCP app can only be added in the deployment configuration"
        if not own:
            return "", f"{raw}: enter the path rather than the full address, e.g. /api/2.0/mcp/sql"
        if host != own:
            return "", f"{raw}: not this workspace; only servers on {own} can be listed"
        text = parsed.path
    elif text.startswith("system.ai."):
        text = MCP_PATH_PREFIXES[1] + text
    text = text.split("?", 1)[0].split("#", 1)[0].rstrip("/")
    if text and not text.startswith("/"):
        text = "/" + text
    if (not _MCP_PATH.match(text) or ".." in text.split("/")
            or not any(text.startswith(p) and len(text) > len(p) for p in MCP_PATH_PREFIXES)):
        return "", f"{raw}: expected a server in this workspace, such as system.ai.atlassian or /api/2.0/mcp/sql"
    return text, None


def get_mcp_server_list() -> List[str]:
    """The MCP servers every agent gets, as the setting resolves. Never raises.

    A stored row is re-checked on read, like `hosts`, because a row can arrive by
    data migration without passing `validate_value`; one with nothing usable in it
    falls back to the deployment's list rather than leaving agents with no tools.
    The env var is the deployer's and passes through unchecked, absolute URLs
    included.
    """
    stored = (_rows().get("mcp_servers") or "").strip()
    servers: List[str] = []
    for part in _split_hosts(stored):
        path, error = parse_mcp_server(part)
        if not error and path not in servers:
            servers.append(path)
    if servers:
        return servers[:MAX_MCP_SERVERS]
    spec = SETTING_SPECS["mcp_servers"]
    return _split_hosts((os.environ.get(spec.env) or "").strip() or spec.default)


def get_int_setting(key: str) -> int:
    spec = SETTING_SPECS[key]
    raw = get_setting(key)
    try:
        value = int(float(raw))
    except (TypeError, ValueError):
        value = int(spec.default)
    if spec.minimum is not None:
        value = max(spec.minimum, value)
    if spec.maximum is not None:
        value = min(spec.maximum, value)
    return value


def _source_of(key: str, rows: Dict[str, str]) -> str:
    if (rows.get(key) or "").strip():
        return "database"
    if (os.environ.get(SETTING_SPECS[key].env) or "").strip():
        return "environment"
    return "default"


def describe_settings() -> List[Dict[str, Any]]:
    """Every setting with its effective value and where that value came from, so
    the admin UI can say "inherited from the deployment" instead of implying an
    admin chose it."""
    rows = _rows(force=True)
    out: List[Dict[str, Any]] = []
    for key, spec in SETTING_SPECS.items():
        fallback = (os.environ.get(spec.env) or "").strip() or spec.default
        value = get_setting(key)
        if spec.kind == "mcp_servers":
            # The env var is comma-separated; the field is one per line.
            fallback, value = "\n".join(_split_hosts(fallback)), "\n".join(_split_hosts(value))
        out.append({
            "key": key,
            "label": spec.label,
            "help": spec.help,
            "kind": spec.kind,
            "group": spec.group,
            "value": value,
            "stored": (rows.get(key) or "").strip(),
            "source": _source_of(key, rows),
            "env_var": spec.env,
            "fallback": fallback,
            "minimum": spec.minimum,
            "maximum": spec.maximum,
            "choices": list(spec.choices),
        })
    return out


def validate_value(key: str, raw: Any) -> Tuple[str, Optional[str]]:
    """(cleaned, error). A cleaned empty string means "delete the row and fall
    back to the env var" — that is how the UI clears an override."""
    if key not in SETTING_SPECS:
        return "", f"Unknown setting '{key}'"
    spec = SETTING_SPECS[key]
    text = ("" if raw is None else str(raw)).strip()
    if not text:
        return "", None

    if spec.kind == "endpoint":
        if len(text) > 200:
            return "", "Endpoint name is too long"
        if any(ch.isspace() for ch in text):
            return "", "Endpoint names cannot contain spaces"
        return text, None

    if spec.kind == "choice":
        if text.lower() not in spec.choices:
            return "", f"{spec.label} must be one of: {', '.join(spec.choices)}"
        return text.lower(), None

    if spec.kind == "bool":
        # Stored as an explicit word rather than as presence/absence, because an
        # empty value already means "clear the override and inherit" — without a
        # spelled-out "false" there would be no way to turn something off whose
        # fallback is on.
        lowered = text.lower()
        if lowered in _TRUTHY:
            return "true", None
        if lowered in _FALSEY:
            return "false", None
        return "", f"{spec.label} must be true or false"

    if spec.kind == "hosts":
        hosts: List[str] = []
        problems: List[str] = []
        for part in _split_hosts(text):
            host, error = parse_app_host(part)
            if error:
                problems.append(error)
            elif host not in hosts:
                hosts.append(host)
        if problems:
            return "", "; ".join(problems[:3]) + ("; …" if len(problems) > 3 else "")
        if len(hosts) > MAX_APP_HOSTS:
            return "", f"At most {MAX_APP_HOSTS} hosts"
        return "\n".join(hosts), None

    if spec.kind == "mcp_servers":
        servers: List[str] = []
        problems = []
        for part in _split_hosts(text):
            path, error = parse_mcp_server(part)
            if error:
                problems.append(error)
            elif path not in servers:
                servers.append(path)
        if problems:
            return "", "; ".join(problems[:3]) + ("; …" if len(problems) > 3 else "")
        if len(servers) > MAX_MCP_SERVERS:
            return "", f"At most {MAX_MCP_SERVERS} servers"
        return "\n".join(servers), None

    if spec.kind == "email":
        from services.email_service import normalize_address

        address = normalize_address(text)
        if not address:
            return "", f"{spec.label} must be one email address, e.g. command-center@example.com"
        return address, None

    if spec.kind == "domains":
        from services.email_service import parse_domain_entry

        domains: List[str] = []
        problems = []
        for part in re.split(r"[\s,;]+", text):
            if not part:
                continue
            entry, error = parse_domain_entry(part)
            if error:
                problems.append(error)
            elif entry not in domains:
                domains.append(entry)
        if problems:
            return "", "; ".join(problems[:3]) + ("; …" if len(problems) > 3 else "")
        if len(domains) > 100:
            return "", "At most 100 domains"
        return "\n".join(domains), None

    if spec.kind == "json":
        # Rejected here rather than at request time: a typo in this field would
        # otherwise surface as an agent failing, far from the field that caused it.
        import json

        try:
            parsed = json.loads(text)
        except ValueError as exc:
            return "", f"Not valid JSON: {exc}"
        if not isinstance(parsed, dict) or not all(isinstance(v, dict) for v in parsed.values()):
            return "", 'Expected an object keyed by model name, e.g. {"my-model": {"temperature": null}}'
        if len(text) > 4000:
            return "", "Too long (4000 characters maximum)"
        # These parameters are spread into the request alongside the endpoint URL and
        # the app's credential, so the names allowed here are a closed list rather
        # than anything the model might accept. `base_url` in this field would send
        # the app's token and its prompts to whatever host it named.
        from services.llm_params import CONFIGURABLE

        stray = sorted({p for params in parsed.values() for p in params} - CONFIGURABLE)
        if stray:
            return "", (f"Not a model parameter: {', '.join(stray)}. "
                        f"Allowed: {', '.join(sorted(CONFIGURABLE))}")
        return json.dumps(parsed, separators=(", ", ": ")), None

    if spec.kind == "text":
        # One line of plain text. Without this branch it would fall through to the
        # integer parse below. Whatever reads the value re-checks its own format,
        # because a row can arrive by data migration without passing here.
        if len(text) > 500:
            return "", f"{spec.label} is too long (500 characters maximum)"
        if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in text):
            return "", f"{spec.label} must be a single line of text"
        return text, None

    try:
        value = int(float(text))
    except (TypeError, ValueError):
        return "", f"{spec.label} must be a whole number"
    if spec.minimum is not None and value < spec.minimum:
        return "", f"{spec.label} must be at least {spec.minimum}"
    if spec.maximum is not None and value > spec.maximum:
        return "", f"{spec.label} must be at most {spec.maximum}"
    return str(value), None


def save_settings(values: Dict[str, Any], username: str = "") -> Dict[str, Any]:
    """Validate and persist. Returns {"saved": [...], "cleared": [...], "errors": {...}}.

    Validation happens before any write, so a request with one bad field changes
    nothing rather than half-applying.
    """
    from database import get_db_connection

    cleaned: Dict[str, str] = {}
    errors: Dict[str, str] = {}
    for key, raw in (values or {}).items():
        value, error = validate_value(key, raw)
        if error:
            errors[key] = error
        else:
            cleaned[key] = value
    if errors:
        return {"saved": [], "cleared": [], "errors": errors}

    saved: List[str] = []
    cleared: List[str] = []
    conn = get_db_connection(settings_env(), physical=True)
    try:
        c = conn.cursor()
        for key, value in cleaned.items():
            if value:
                c.execute(
                    """
                    INSERT INTO app_settings (key, value, updated_by)
                    VALUES (%s, %s, %s)
                    ON CONFLICT (key) DO UPDATE
                       SET value = EXCLUDED.value,
                           updated_by = EXCLUDED.updated_by,
                           timestamp = CURRENT_TIMESTAMP
                    """,
                    (key, value, username or ""),
                )
                saved.append(key)
            else:
                c.execute("DELETE FROM app_settings WHERE key = %s", (key,))
                cleared.append(key)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        try:
            conn.close()
        except Exception:  # noqa: BLE001
            pass

    invalidate()
    return {"saved": saved, "cleared": cleared, "errors": {}}
