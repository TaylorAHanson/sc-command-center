"""Tests for services/view_bundle.py: a view as a file, and what importing one writes.

Pure: no database and no access list. What's pinned:

- an export carries the version of each widget the view shows (a manager's
  draft, a pinned version, else the current one), once per widget;
- a file that isn't a view file, or is from a newer app, is refused with a
  reason, and a widget file is pointed at Widget Studio;
- importing reuses a target widget only when it is the same widget and usable,
  keeps an id the target has never seen, and copies under a new id otherwise;
- a view whose id is taken moves its first tab, and the links to it, along;
- version pins and agents the importer can't use are dropped.
"""
import copy
import itertools
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "server"))

from services import app_spec, view_bundle  # noqa: E402

VIEW = "11111111-1111-4111-8111-111111111111"
CHART = "22222222-2222-4222-8222-222222222222"
TABLE = "33333333-3333-4333-8333-333333333333"
GONE = "44444444-4444-4444-8444-444444444444"


def is_custom(value):
    return isinstance(value, str) and len(value) == 36


def ids(prefix="new"):
    counter = itertools.count(1)
    return lambda: f"{prefix}-{next(counter)}"


def entry(widget_id, code="export default () => null", **over):
    base = {"id": widget_id, "name": f"W {widget_id[:4]}", "tsx_code": code, "data_source_type": "none",
            "data_source": None, "configuration_mode": "none", "config_schema": None,
            "layout_kind": "card", "is_executable": False}
    base.update(over)
    return base


def spec_for(*widgets, tabs=None):
    spec = app_spec.legacy_spec(VIEW, list(widgets))
    if tabs:
        spec["tabs"] += tabs
    return spec


def bundle(spec, widgets, **view):
    return {"__type": "sccc-view", "version": 1,
            "view": {"id": VIEW, "name": "Ops", "domain": "Supply", "spec": spec, **view},
            "widgets": widgets}


def plan(raw, *, usable=None, taken=(), app_taken=False, agents=()):
    return view_bundle.plan(
        view_bundle.parse(raw), usable_widgets=usable or {}, taken_widget_ids=set(taken),
        app_id_taken=app_taken, usable_agents=set(agents), is_custom=is_custom, new_id=ids(),
    )


def refused(raw):
    try:
        view_bundle.parse(raw)
    except view_bundle.BundleError as e:
        return str(e)
    raise AssertionError("expected the file to be refused")


# ------------------------------------------------------------------ export

def test_export_takes_the_draft_in_draft_mode_and_the_current_version_otherwise():
    spec = spec_for({"i": "a", "type": CHART})
    rows = [{"id": CHART, "version": 2, "is_latest": True, "tsx_code": "v2"},
            {"id": CHART, "version": 1, "is_latest": False, "tsx_code": None},
            {"id": CHART, "version": 0, "is_draft": True, "is_latest": False, "tsx_code": "draft"}]
    assert [r["tsx_code"] for r in view_bundle.chosen_rows(rows, spec, draft=True)] == ["draft"]
    assert [r["tsx_code"] for r in view_bundle.chosen_rows(rows, spec, draft=False)] == ["v2"]


def test_export_takes_the_version_a_placement_pins():
    spec = spec_for({"i": "a", "type": CHART, "props": {"_version": "1"}})
    rows = [{"id": CHART, "version": 2, "is_latest": True, "tsx_code": "v2"},
            {"id": CHART, "version": 1, "is_latest": False, "tsx_code": "v1"}]
    assert [r["tsx_code"] for r in view_bundle.chosen_rows(rows, spec, draft=False)] == ["v1"]


def test_export_lists_each_widget_once_and_skips_built_ins():
    spec = spec_for({"i": "a", "type": CHART}, {"i": "b", "type": "iframe"},
                    tabs=[{"id": "t2", "name": "Two", "widgets": [{"i": "c", "type": CHART}]}])
    rows = [{"id": CHART, "version": 1, "is_latest": True, "tsx_code": "v1"}]
    chosen = view_bundle.chosen_rows(rows, spec, draft=False)
    assert len(chosen) == 1


def test_a_built_file_reads_back_and_carries_the_studio_fields():
    spec = spec_for({"i": "a", "type": CHART})
    row = {"id": CHART, "name": "Chart", "tsx_code": "x", "config_schema": '[{"key": "n"}]',
           "is_executable": 1, "layout_kind": None, "created_by": "someone", "snapshot": "big"}
    built = view_bundle.build({"id": VIEW, "name": "Ops", "is_locked": 0}, spec, [row],
                              exported_at="2026-12-01T00:00:00+00:00", exported_from="dev")
    widget = built["widgets"][0]
    assert widget["config_schema"] == [{"key": "n"}] and widget["is_executable"] is True
    assert widget["layout_kind"] == "card"
    assert "created_by" not in widget and "snapshot" not in widget, "who made it and its thumbnail stay home"
    parsed = view_bundle.parse(built)
    assert parsed.view["name"] == "Ops" and parsed.widgets[0]["id"] == CHART


# ------------------------------------------------------------------- parse

def test_files_that_are_not_view_files_are_refused_with_a_reason():
    assert "widget file" in refused({"__type": "sccc-widget", "widget": {}})
    assert "not a view file" in refused({"hello": 1})
    assert "not a view file" in refused([1, 2])
    assert "newer version" in refused({**bundle(spec_for(), []), "version": 2})
    assert "no layout" in refused(bundle({"tabs": "nope"}, []))
    assert "name and code" in refused(bundle(spec_for(), [entry(CHART, code="  ")]))
    assert "twice" in refused(bundle(spec_for(), [entry(CHART), entry(CHART)]))


# -------------------------------------------------------------------- plan

def test_a_widget_the_target_never_had_keeps_its_id():
    p = plan(bundle(spec_for({"i": "a", "type": CHART}), [entry(CHART)]))
    assert [wid for wid, _ in p.create] == [CHART] and p.reused == []
    assert p.spec["tabs"][0]["widgets"][0]["type"] == CHART


def test_the_same_widget_already_here_is_reused_not_copied():
    held = {CHART: {**entry(CHART), "name": "Renamed here", "config_schema": "null", "is_executable": 0}}
    p = plan(bundle(spec_for({"i": "a", "type": CHART}), [entry(CHART)]), usable=held, taken=[CHART])
    assert p.create == [] and p.reused == [CHART], "a different name alone doesn't make it another widget"


def test_a_different_widget_under_the_same_id_is_copied_under_a_new_one():
    held = {CHART: entry(CHART, code="something else")}
    p = plan(bundle(spec_for({"i": "a", "type": CHART}), [entry(CHART)]), usable=held, taken=[CHART])
    assert [wid for wid, _ in p.create] == ["new-1"]
    assert p.spec["tabs"][0]["widgets"][0]["type"] == "new-1"


def test_a_taken_id_the_importer_cannot_use_is_never_reused():
    p = plan(bundle(spec_for({"i": "a", "type": CHART}), [entry(CHART)]), taken=[CHART])
    assert [wid for wid, _ in p.create] == ["new-1"] and p.reused == []


def test_widgets_the_view_does_not_place_are_not_created():
    p = plan(bundle(spec_for({"i": "a", "type": CHART}), [entry(CHART), entry(TABLE)]))
    assert [wid for wid, _ in p.create] == [CHART]


def test_a_placed_widget_neither_in_the_file_nor_here_is_reported():
    p = plan(bundle(spec_for({"i": "a", "type": GONE}, {"i": "b", "type": TABLE}), []),
             usable={TABLE: entry(TABLE)})
    assert p.unresolved == [GONE], "one the importer can use here needs nothing from the file"
    assert [w["type"] for w in p.spec["tabs"][0]["widgets"]] == [GONE, TABLE]


def test_version_pins_are_dropped():
    spec = spec_for({"i": "a", "type": CHART, "props": {"_version": 3, "title": "Hi"}},
                    {"i": "b", "type": "iframe", "props": {"_version": 3}})
    p = plan(bundle(spec, [entry(CHART)]))
    props = [w["props"] for w in p.spec["tabs"][0]["widgets"]]
    assert props[0] == {"title": "Hi"}
    assert props[1] == {"_version": 3}, "a built-in type has no stored versions; its props are its own"


def test_the_view_keeps_its_id_unless_it_is_taken_and_then_its_first_tab_moves_with_it():
    spec = spec_for({"i": "a", "type": "iframe", "props": {"go": {"tab": VIEW}}},
                    tabs=[{"id": "t2", "name": "Two", "widgets": []}])
    kept = plan(bundle(spec, []))
    assert kept.app_id == VIEW and kept.spec["tabs"][0]["id"] == VIEW

    moved = plan(bundle(spec, []), app_taken=True)
    assert moved.app_id == "new-1"
    assert [t["id"] for t in moved.spec["tabs"]] == ["new-1", "t2"]
    assert moved.spec["tabs"][0]["widgets"][0]["props"]["go"] == {"tab": "new-1"}
    app_spec.validate_spec(moved.spec, moved.app_id)


def test_agents_the_importer_cannot_use_here_are_unpinned_and_reported():
    spec = spec_for(tabs=[{"id": "t2", "name": "Two", "widgets": [], "pinned_agent_id": "agent-b"},
                          {"id": "t3", "name": "Three", "widgets": [], "pinned_agent_id": "default"}])
    raw = bundle(spec, [], pinned_agent_id="agent-a")
    assert view_bundle.agent_ids(view_bundle.parse(raw)) == ["agent-a", "agent-b"]
    p = plan(raw, agents=["agent-b"])
    assert p.pinned_agent_id is None and p.agents_cleared == ["agent-a"]
    assert [t["pinned_agent_id"] for t in p.spec["tabs"][1:]] == ["agent-b", "default"]


def test_planning_leaves_the_file_as_it_was():
    raw = bundle(spec_for({"i": "a", "type": CHART, "props": {"_version": 1}}), [entry(CHART)])
    before = copy.deepcopy(raw)
    plan(raw, taken=[CHART], app_taken=True)
    assert raw == before


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for test in tests:
        test()
        print(f"PASS {test.__name__}")
    print(f"\n{len(tests)} passed")
