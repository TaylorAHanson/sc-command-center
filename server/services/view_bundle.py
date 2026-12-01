"""A view as a file: what a view's Export to file writes and Import view reads.

Views, widgets and agents are rows in one deployment's database, so the only way
to move a view to another Command Center (Dev to Prod, a customer's own copy) was
a whole Data Migration snapshot, which only an Administrator can take. A view file
carries one view and the widgets it places, so the view renders wherever it lands,
and anyone may import one. Widget entries have the shape of a Widget Studio
`.widget.json` file's `widget` (plus the id), so the two formats agree.

Agents are not carried: an agent is wired to tools and data that belong to the
app it lives in. A pin survives an import only where the target already has that
agent and the importer can use it.

Importing changes nothing already in the target:

- the view is new, and a draft only its importer can see until they share and
  publish it, which publishes the imported widgets with it;
- a widget the target already holds under the same id, with the same code and
  data source, and which the importer can use, is reused rather than copied
  (a Data Migration snapshot keeps ids, so the same widget usually has the same
  id in both apps);
- one with different content there becomes a new widget under a new id, never a
  draft of somebody else's widget;
- an id the target has never seen is kept, so importing the same file twice
  reuses what the first import made instead of copying it again. The view's id is
  kept the same way, and when it is taken the view's first tab, which is named
  by the view's id, moves with it.

Version pins (`props._version`) are dropped: version numbers belong to the app
that minted them, and the file carries the version the view showed.

Nothing here touches the database; `routes/apps.py` reads and writes, and
`tests/test_view_bundle.py` pins the rules.
"""
import copy
import json
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional, Sequence, Set, Tuple

from services import app_spec

TYPE = "sccc-view"
FORMAT_VERSION = 1
MAX_WIDGETS = 200

#: What a widget entry carries: the Widget Studio file's fields.
WIDGET_FIELDS = (
    "name", "description", "help_text", "category", "domain", "tsx_code",
    "is_executable", "open_in_new_tab_link", "layout_kind", "data_source_type",
    "data_source", "default_w", "default_h", "configuration_mode", "config_schema",
)

#: What decides whether a target's widget is the one in the file: what it runs
#: and what it reads. A different name or description alone doesn't make it a
#: different widget.
SAME_FIELDS = ("tsx_code", "data_source_type", "data_source", "configuration_mode", "config_schema",
               "layout_kind", "is_executable")


class BundleError(ValueError):
    """A file that isn't a view file, or one this version can't read."""


def _schema(value: Any) -> Any:
    """`config_schema` as data: the table holds text, a studio file holds the list."""
    if isinstance(value, str):
        try:
            return json.loads(value) if value.strip() else None
        except ValueError:
            return value
    return value


def widget_entry(row: Mapping[str, Any]) -> Dict[str, Any]:
    entry: Dict[str, Any] = {"id": row.get("id")}
    for key in WIDGET_FIELDS:
        entry[key] = row.get(key)
    entry["config_schema"] = _schema(entry["config_schema"])
    entry["is_executable"] = bool(entry["is_executable"])
    entry["layout_kind"] = "page" if entry.get("layout_kind") == "page" else "card"
    return entry


def _pin(props: Any) -> Optional[int]:
    version = props.get("_version") if isinstance(props, dict) else None
    if isinstance(version, str) and version.strip().isdigit():
        version = int(version.strip())
    if isinstance(version, int) and not isinstance(version, bool) and version > 0:
        return version
    return None


def chosen_rows(rows: Sequence[Mapping[str, Any]], spec: Dict[str, Any], *, draft: bool) -> List[Mapping[str, Any]]:
    """The row to export for each widget the view places, in the order they appear.

    What the view shows: in draft mode a widget's draft, if the caller has one;
    otherwise the version its first placement pins, else the current one. A widget
    placed twice at different versions is exported once, as its first placement
    shows it.
    """
    by_id: Dict[str, List[Mapping[str, Any]]] = {}
    for r in rows:
        by_id.setdefault(str(r.get("id")), []).append(r)
    out: List[Mapping[str, Any]] = []
    seen: Set[str] = set()
    for widget in app_spec.all_widgets(spec):
        widget_id = widget.get("type")
        if not isinstance(widget_id, str) or widget_id in seen or widget_id not in by_id:
            continue
        seen.add(widget_id)
        candidates = [r for r in by_id[widget_id] if r.get("tsx_code")]
        pinned = _pin(widget.get("props"))
        pick = (
            (next((r for r in candidates if r.get("is_draft")), None) if draft else None)
            or (next((r for r in candidates if not r.get("is_draft") and r.get("version") == pinned), None)
                if pinned else None)
            or next((r for r in candidates if not r.get("is_draft") and r.get("is_latest")), None)
            or next(iter(candidates), None)
        )
        if pick is not None:
            out.append(pick)
    return out


def build(view: Mapping[str, Any], spec: Dict[str, Any], widget_rows: Iterable[Mapping[str, Any]], *,
          exported_at: str, exported_from: Optional[str]) -> Dict[str, Any]:
    return {
        "__type": TYPE,
        "version": FORMAT_VERSION,
        "exported_at": exported_at,
        "exported_from": exported_from,
        "view": {
            "id": view.get("id"),
            "name": view.get("name") or "",
            "domain": view.get("domain"),
            "is_locked": bool(view.get("is_locked")),
            "pinned_agent_id": view.get("pinned_agent_id") or None,
            "spec": spec,
        },
        "widgets": [widget_entry(r) for r in widget_rows],
    }


@dataclass
class Parsed:
    view: Dict[str, Any]
    widgets: List[Dict[str, Any]]


def parse(raw: Any) -> Parsed:
    """The view and widgets in a file, or BundleError saying why it can't be imported."""
    if not isinstance(raw, dict):
        raise BundleError("This is not a view file.")
    if raw.get("__type") == "sccc-widget":
        raise BundleError("This is a widget file. Open it from Widget Studio's ⋯ menu → Import from file….")
    if raw.get("__type") != TYPE or not isinstance(raw.get("view"), dict):
        raise BundleError("This is not a view file. Export one from a view's ⋯ menu → Export to file.")
    version = raw.get("version")
    if not isinstance(version, int) or isinstance(version, bool) or version > FORMAT_VERSION:
        raise BundleError("This view file was written by a newer version of Command Center.")
    view = raw["view"]
    if not isinstance(view.get("spec"), dict) or not isinstance(view["spec"].get("tabs"), list):
        raise BundleError("The view file has no layout.")
    widgets_in = raw.get("widgets") or []
    if not isinstance(widgets_in, list):
        raise BundleError("The view file's widgets must be a list.")
    if len(widgets_in) > MAX_WIDGETS:
        raise BundleError(f"A view file may hold at most {MAX_WIDGETS} widgets.")
    widgets: List[Dict[str, Any]] = []
    seen: Set[str] = set()
    for position, entry in enumerate(widgets_in, start=1):
        if not isinstance(entry, dict):
            raise BundleError(f"Widget {position} in the file is not an object.")
        widget_id = entry.get("id")
        if not isinstance(widget_id, str) or not widget_id.strip():
            raise BundleError(f"Widget {position} in the file has no id.")
        widget_id = widget_id.strip()
        if widget_id in seen:
            raise BundleError(f"The file holds widget {widget_id} twice.")
        seen.add(widget_id)
        if not (entry.get("name") or "").strip() or not (entry.get("tsx_code") or "").strip():
            raise BundleError(f"Widget {position} in the file needs a name and code.")
        widgets.append({**entry, "id": widget_id})
    return Parsed(view=view, widgets=widgets)


def same_widget(held: Optional[Mapping[str, Any]], entry: Mapping[str, Any]) -> bool:
    """Whether the target's widget runs and reads what the file's does."""
    if not held:
        return False
    for key in SAME_FIELDS:
        a, b = held.get(key), entry.get(key)
        if key == "config_schema":
            a, b = _schema(a), _schema(b)
        elif key == "is_executable":
            a, b = bool(a), bool(b)
        elif key == "layout_kind":
            a, b = (a or "card"), (b or "card")
        elif key in ("data_source_type", "configuration_mode"):
            # Rows from before these were always written hold NULL for "none".
            a, b = (a or "none"), (b or "none")
        if (a or None) != (b or None):
            return False
    return True


@dataclass
class Plan:
    app_id: str
    spec: Dict[str, Any]
    pinned_agent_id: Optional[str]
    #: (id in the target, the file's entry): widgets to create.
    create: List[Tuple[str, Dict[str, Any]]] = field(default_factory=list)
    #: Ids of target widgets the view will place as they are.
    reused: List[str] = field(default_factory=list)
    #: Widgets the view places that are neither in the file nor usable here.
    unresolved: List[str] = field(default_factory=list)
    #: Agent ids pinned in the file that the importer can't use here.
    agents_cleared: List[str] = field(default_factory=list)


def plan(
    parsed: Parsed,
    *,
    usable_widgets: Mapping[str, Mapping[str, Any]],
    taken_widget_ids: Set[str],
    app_id_taken: bool,
    usable_agents: Set[str],
    is_custom: Callable[[Any], bool],
    new_id: Callable[[], str],
) -> Plan:
    """What importing ``parsed`` writes, given what the target holds.

    ``usable_widgets`` is each widget the importer can use here, as they see it,
    by id; ``taken_widget_ids`` every widget id with any row or draft here at all,
    retired ones included, since reusing one would hand its history to the importer.
    """
    view = parsed.view
    source_app_id = str(view.get("id") or "").strip()
    app_id = new_id() if app_id_taken or not source_app_id else source_app_id

    ids: Dict[str, str] = {}
    out = Plan(app_id=app_id, spec={}, pinned_agent_id=None)
    placed = set(placed_ids(parsed, is_custom))
    for entry in parsed.widgets:
        source = entry["id"]
        if source not in placed:
            continue  # nothing on the view would show it
        if same_widget(usable_widgets.get(source), entry):
            ids[source] = source
            out.reused.append(source)
            continue
        target = new_id() if source in taken_widget_ids else source
        ids[source] = target
        out.create.append((target, entry))

    spec = copy.deepcopy(view["spec"])
    # The view's first tab is named by the view's id; a view that moves to a new id
    # takes its tab along, and widgets that link to that tab follow.
    tab_ids = {source_app_id: app_id} if source_app_id and app_id != source_app_id else {}
    unresolved: Dict[str, None] = {}
    for tab in spec.get("tabs") or []:
        if not isinstance(tab, dict):
            continue
        if tab.get("id") in tab_ids:
            tab["id"] = tab_ids[tab["id"]]
        for widget in tab.get("widgets") or []:
            if not isinstance(widget, dict):
                continue
            widget_id = widget.get("type")
            props = widget.get("props")
            if isinstance(props, dict):
                props = app_spec.retarget_links(props, tab_ids) if tab_ids else dict(props)
                widget["props"] = props
            if not is_custom(widget_id):
                continue
            if widget_id in ids:
                widget["type"] = ids[widget_id]
            elif widget_id not in usable_widgets:
                unresolved[widget_id] = None
            if isinstance(props, dict):
                props.pop("_version", None)

    agents: Dict[str, None] = {}

    def keep_agent(agent_id: Any) -> Optional[str]:
        value = agent_id.strip() if isinstance(agent_id, str) else ""
        if not value or value == "default" or value in usable_agents:
            return value or None
        agents[value] = None
        return None

    for tab in spec.get("tabs") or []:
        if isinstance(tab, dict) and tab.get("pinned_agent_id"):
            tab["pinned_agent_id"] = keep_agent(tab["pinned_agent_id"])

    out.spec = spec
    out.pinned_agent_id = keep_agent(view.get("pinned_agent_id"))
    out.unresolved = list(unresolved)
    out.agents_cleared = list(agents)
    return out


def agent_ids(parsed: Parsed) -> List[str]:
    """Every agent the file's view pins, at view level or on a tab."""
    pins = [parsed.view.get("pinned_agent_id")]
    pins += [t.get("pinned_agent_id") for t in parsed.view["spec"].get("tabs") or [] if isinstance(t, dict)]
    return list(dict.fromkeys(p.strip() for p in pins if isinstance(p, str) and p.strip() and p.strip() != "default"))


def placed_ids(parsed: Parsed, is_custom: Callable[[Any], bool]) -> List[str]:
    """Every stored widget the file's view places, each once."""
    ids, _ = app_spec.placed_widgets(parsed.view["spec"])
    return [i for i in ids if is_custom(i)]
