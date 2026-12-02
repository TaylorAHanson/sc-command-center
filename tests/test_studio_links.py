"""Standalone tests for links from other apps that open Widget Studio.

Covers the parts that need no database: the feature is off by default, the
studio offers a way back only to a listed app (or localhost on a developer's
machine), never to wherever a link points, and a widget's first save credits a
link only in the shapes the link itself had to pass.
"""
import os
import re
import sys
from contextlib import contextmanager

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "server"))

from services import settings_store, studio_links  # noqa: E402

LISTED = "catalog-1234567890.aws.databricksapps.com"


@contextmanager
def stored(rows, app_environment=""):
    original_reader = settings_store._read_rows
    original_env = os.environ.get("APP_ENVIRONMENT")
    settings_store._read_rows = lambda: rows
    settings_store.invalidate()
    os.environ["APP_ENVIRONMENT"] = app_environment
    for spec in (settings_store.SETTING_SPECS["studio_links_enabled"],
                 settings_store.SETTING_SPECS["studio_link_back_hosts"]):
        os.environ.pop(spec.env, None)
    try:
        yield
    finally:
        settings_store._read_rows = original_reader
        settings_store.invalidate()
        if original_env is None:
            os.environ.pop("APP_ENVIRONMENT", None)
        else:
            os.environ["APP_ENVIRONMENT"] = original_env


def test_links_are_off_by_default():
    with stored({}):
        assert studio_links.enabled() is False
        cap = studio_links.capability()
        assert cap["available"] is False and cap["next_step"]


def test_switching_it_on_makes_it_available():
    with stored({"studio_links_enabled": "true"}):
        assert studio_links.capability()["available"] is True


def test_a_listed_app_gets_its_back_link():
    with stored({"studio_link_back_hosts": LISTED}):
        assert studio_links.back_link_allowed(f"https://{LISTED}/discovery?asset=main.sc.t")


def test_a_whole_listed_workspace_counts():
    with stored({"studio_link_back_hosts": "*-1234567890.aws.databricksapps.com"}):
        assert studio_links.back_link_allowed("https://other-1234567890.aws.databricksapps.com/x")
        assert not studio_links.back_link_allowed("https://other-999999999.aws.databricksapps.com/x")


def test_anything_else_gets_no_back_link():
    with stored({"studio_link_back_hosts": LISTED}):
        for url in (
            "",
            "https://evil.example.com/",
            f"http://{LISTED}/",                 # not https
            f"https://{LISTED}:8443/",           # a port
            f"https://user:pw@{LISTED}/",        # credentials
            f"https://{LISTED}.evil.example.com/",
            "javascript:alert(1)",
            "http://localhost:5173/discovery",   # localhost outside local dev
        ):
            assert not studio_links.back_link_allowed(url), url


def test_localhost_is_allowed_only_on_a_developers_machine():
    with stored({}, app_environment="local"):
        assert studio_links.back_link_allowed("http://localhost:5173/discovery?asset=a.b.c")
        assert not studio_links.back_link_allowed("https://evil.example.com/")


def test_a_first_save_credits_a_well_formed_link():
    with stored({"studio_links_enabled": "true"}):
        assert studio_links.link_origin({"app": "atlas", "asset": "`my cat`.sales.`order lines`"}) == {
            "via": "link", "from_app": "atlas", "asset": "`my cat`.sales.`order lines`"}


def test_a_malformed_or_switched_off_link_credits_nothing():
    with stored({"studio_links_enabled": "true"}):
        for value in (
            None, "atlas", [], {},
            {"app": "atlas"},
            {"app": "Atlas!", "asset": "main.sc.t"},
            {"app": "atlas", "asset": "main.sc.t; DROP TABLE x"},
            {"app": "atlas", "asset": "a.b.c.d"},
            {"app": "atlas", "asset": ["main.sc.t"]},
        ):
            assert studio_links.link_origin(value) is None, value
    with stored({}):
        assert studio_links.link_origin({"app": "atlas", "asset": "main.sc.t"}) is None


def test_the_credit_survives_the_activity_filter():
    from services import activity

    detail = {"via": "link", "from_app": "atlas", "asset": "main.sc.t"}
    assert activity.clean_detail(detail) == detail


def test_the_server_checks_the_shapes_the_browser_does():
    path = os.path.join(os.path.dirname(__file__), "..", "src", "studioLink.ts")
    with open(path, encoding="utf-8") as f:
        source = f.read()
    ts_part = re.search(r"const UC_PART = '([^']+)';", source).group(1)
    ts_slug = re.search(r"const SLUG = /(.+)/;", source).group(1)
    assert ts_part == studio_links.UC_PART
    assert ts_slug == studio_links._SLUG.pattern


if __name__ == "__main__":
    tests = [
        test_links_are_off_by_default,
        test_switching_it_on_makes_it_available,
        test_a_listed_app_gets_its_back_link,
        test_a_whole_listed_workspace_counts,
        test_anything_else_gets_no_back_link,
        test_localhost_is_allowed_only_on_a_developers_machine,
        test_a_first_save_credits_a_well_formed_link,
        test_a_malformed_or_switched_off_link_credits_nothing,
        test_the_credit_survives_the_activity_filter,
        test_the_server_checks_the_shapes_the_browser_does,
    ]
    for test in tests:
        test()
        print(f"PASS {test.__name__}")
    print(f"{len(tests)} passed")
