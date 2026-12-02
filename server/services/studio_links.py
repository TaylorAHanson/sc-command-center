"""Links from other apps that open Widget Studio with a request filled in.

A governed data catalog app can offer "Create widget in Command Center" on a
table, view or metric view. Its button is a plain browser link to this app —
`?studio=new&src=…&asset=…&kind=…&back=…`, read by `src/studioLink.ts` — so no
token, data or server-to-server call crosses between the apps. The studio fills
in its message box and waits; the person presses send, and the research tools
read the asset as them.

Two settings govern it (`settings_store`):

  * `studio_links_enabled`, off by default, is the `studio_links` capability:
    off, the browser ignores such links.
  * `studio_link_back_hosts` lists the apps whose links may offer a way back.
    A link can name any page as its `back`, so the studio shows "View in …" only
    when `back_link_allowed` says its host is listed. Locally (APP_ENVIRONMENT
    local) a localhost back link is allowed too, so the handoff can be tried
    between two dev servers.

A widget first saved in a studio a link opened says so in its save body
(`from_link`), and `routes/custom_widgets.py` adds `link_origin`'s answer to its
`widget.create` activity row, so how often the button turns into a widget can be
counted. The body is the browser's word, so it is held to the shapes the link
itself had to pass.
"""

from __future__ import annotations

import re
from typing import Any, Dict, Optional
from urllib.parse import urlsplit

from config.settings import get_app_environment
from services.capabilities import result

ENABLED_KEY = "studio_links_enabled"
BACK_HOSTS_KEY = "studio_link_back_hosts"
_LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1"})

# The same shapes `src/studioLink.ts` checks a link against (SLUG, UC_PART);
# tests/test_studio_links.py keeps the two in step.
_SLUG = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$")
UC_PART = "(?:[A-Za-z0-9_-]{1,255}|`[A-Za-z0-9_ -]{1,255}`)"
_UC_FULL_NAME = re.compile(rf"^{UC_PART}(?:\.{UC_PART}){{0,2}}$")


def enabled() -> bool:
    from services.settings_store import get_bool_setting

    return get_bool_setting(ENABLED_KEY)


def capability() -> Dict[str, Any]:
    if enabled():
        return result(True)
    return result(
        False,
        missing=["Links from other apps are switched off"],
        next_step="Turn on \"Open Widget Studio from other apps' links\" in Settings, "
                  "then list the sending app under \"Apps whose links may offer a way back\".",
    )


def back_link_allowed(url: str) -> bool:
    """Whether the studio may show `url` as the way back. Never raises.

    https to a listed Databricks App, or http(s) to localhost on a developer's
    machine. A failure to read the list narrows, never widens.
    """
    try:
        if not url or len(url) > 2000:
            return False
        parts = urlsplit(url)
        host = (parts.hostname or "").lower()
        if parts.username or parts.password or not host:
            return False
        if host in _LOCAL_HOSTS:
            return get_app_environment() == "local" and parts.scheme in ("http", "https")
        if parts.scheme != "https" or parts.port is not None:
            return False
        from services.settings_store import get_host_list_setting
        from services.widget_safety import host_in_app_list

        return host_in_app_list(host, get_host_list_setting(BACK_HOSTS_KEY))
    except Exception:  # noqa: BLE001 - a broken check hides a link, nothing more
        return False


def link_origin(value: Any) -> Optional[Dict[str, str]]:
    """The activity detail for a widget first saved from a link, or None. Never raises.

    `value` is the save body's `from_link`, `{"app": <slug>, "asset": <UC name>}`.
    The key is `from_app` rather than `source`, which `activity.clean_detail`
    drops as a name for user content. With links switched off no studio was
    opened by one, so a body claiming otherwise is ignored.
    """
    try:
        if not isinstance(value, dict):
            return None
        app, asset = value.get("app"), value.get("asset")
        if not isinstance(app, str) or not isinstance(asset, str):
            return None
        if not _SLUG.match(app) or not _UC_FULL_NAME.match(asset) or not enabled():
            return None
        return {"via": "link", "from_app": app, "asset": asset}
    except Exception:  # noqa: BLE001 - attribution is a nicety; the save goes ahead without it
        return None
