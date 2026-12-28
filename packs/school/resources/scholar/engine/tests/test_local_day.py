"""D2L due dates land on the day and hour the student's own clock shows: the zone is this computer's, as Kea names it
(KEA_TZ), never one built into the engine."""

from __future__ import annotations

import os
import time
from datetime import date

import pytest

from academic_sync import cli


@pytest.fixture
def machine_in_tokyo():
    if not hasattr(time, "tzset"):
        yield  # (Windows can't change the process zone; the configured zone is used either way.)
        return
    old = os.environ.get("TZ")
    os.environ["TZ"] = "Asia/Tokyo"
    time.tzset()
    yield
    if old is None:
        os.environ.pop("TZ", None)
    else:
        os.environ["TZ"] = old
    time.tzset()


def test_late_evening_due_date_is_that_day_in_denver(machine_in_tokyo):
    # 11:59 PM Mountain on Nov 3 is 06:59 UTC on Nov 4.
    assert cli._local_day("2026-11-04T06:59:00.000Z", cli._class_zone("America/Denver")) == date(2026, 11, 3)


def test_default_uses_configured_zone(monkeypatch):
    class Cfg:
        timezone = "America/Denver"

    from academic_sync import config

    monkeypatch.setattr(config, "get_config", lambda: Cfg())
    monkeypatch.setenv("KEA_TZ", "Asia/Tokyo")
    assert cli._local_day("2026-11-04T06:59:00.000Z") == date(2026, 11, 3)
    # Daylight saving time: 11:59 PM MDT on Oct 20 is 05:59 UTC on Oct 21.
    assert cli._local_day("2026-10-21T05:59:00Z") == date(2026, 10, 20)


def test_no_zone_set_falls_back_to_machine(monkeypatch):
    class Cfg:
        timezone = ""

    from academic_sync import config

    monkeypatch.setattr(config, "get_config", lambda: Cfg())
    monkeypatch.delenv("KEA_TZ")
    assert cli._class_zone() is None
    from datetime import datetime

    expected = datetime.fromisoformat("2026-11-04T06:59:00+00:00").astimezone().date()
    assert cli._local_day("2026-11-04T06:59:00Z") == expected


def test_the_default_is_this_computers_zone_not_a_built_in_one(monkeypatch):
    # The engine's own config names no zone (it once said America/Denver, for everyone).
    from academic_sync.config import AppConfig, clear_caches, get_config, zone_name

    clear_caches()
    assert AppConfig().timezone == "" and get_config().timezone == ""
    # 11:59 PM Eastern on Dec 1 is 04:59 UTC on Dec 2; 1:00 AM Eastern on Dec 4 is 06:00 UTC.
    monkeypatch.setenv("KEA_TZ", "America/New_York")
    assert zone_name() == "America/New_York"
    assert cli._local_at("2026-12-02T04:59:00.000Z").strftime("%Y-%m-%d %H:%M") == "2026-12-01 23:59"
    assert cli._local_day("2026-12-04T06:00:00.000Z") == date(2026, 12, 4)
    monkeypatch.setenv("KEA_TZ", "Europe/London")
    assert cli._local_at("2026-12-01T23:59:00.000Z").strftime("%Y-%m-%d %H:%M") == "2026-12-01 23:59"
    # Kea didn't name one (the engine run by hand): this computer's clock, still not a built-in zone.
    monkeypatch.delenv("KEA_TZ")
    assert zone_name() is None and cli._class_zone() is None
    from datetime import datetime

    assert cli._local_at("2026-12-02T04:59:00.000Z") == datetime.fromisoformat("2026-12-02T04:59:00+00:00").astimezone()


def test_a_zone_in_a_config_file_wins(monkeypatch):
    class Cfg:
        timezone = "America/Denver"

    from academic_sync import config

    monkeypatch.setattr(config, "get_config", lambda: Cfg())
    monkeypatch.setenv("KEA_TZ", "America/New_York")
    assert config.zone_name() == "America/Denver"


def test_bad_values():
    assert cli._local_day(None) is None
    assert cli._local_day("not a date") is None
