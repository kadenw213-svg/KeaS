"""Graded work the class site's own records list, checked against the calendar (Kea 0.117, from the AI audit: B2, B3).

- `d2l-reconcile --add-missing` creates the assignment folders, quizzes and discussions the site lists with a due date
  that aren't on the calendar, straight from the site's record (exact name, day, due time, points), instead of the
  daily check's Claude retyping them. Anything unclear (no due date, a late or extra-credit folder, grade-book only)
  stays listed for the daily check to judge.
- Matching compares the due time and points too, and `--fix-details` corrects them to the site's.
"""

from __future__ import annotations

import json
import uuid
from datetime import date, time

import pytest
from typer.testing import CliRunner

from academic_sync.cli import app

runner = CliRunner()
DAY = "2026-11-29"


@pytest.fixture()
def data(tmp_path, monkeypatch):
    from academic_sync.config import clear_caches
    from academic_sync.db.migrations import run_migrations
    from academic_sync.db.session import get_engine, reset_engine_cache

    d = tmp_path / "data"
    d.mkdir()
    reset_engine_cache()
    monkeypatch.setenv("ACADEMIC_SYNC_DB_PATH", str(d / "test.db"))
    monkeypatch.setenv("KEA_ENGINE_DATA_DIR", str(d))
    clear_caches()
    run_migrations(get_engine(f"sqlite:///{(d / 'test.db').as_posix()}"))
    r = runner.invoke(app, ["course", "add", "--code", "BIO1010", "--name", "Bio", "--term", "Fall 2026"])
    assert r.exit_code == 0, r.stdout
    yield d
    clear_caches()
    reset_engine_cache()


def _precheck(d, **areas):
    folder = d / "digests" / "kea-precheck" / DAY
    folder.mkdir(parents=True, exist_ok=True)
    for area, rows in areas.items():
        (folder / f"BIO1010-{area}.json").write_text(json.dumps(rows), encoding="utf-8")
    return folder


def _items():
    from academic_sync.db import repository
    from academic_sync.db.session import session_scope

    with session_scope() as s:
        c = repository.get_course_by_code(s, "BIO1010") if hasattr(repository, "get_course_by_code") else None
        cid = c.id if c else s.execute(__import__("sqlalchemy").text("SELECT id FROM courses WHERE course_code = 'BIO1010'")).scalar()
        return [i for i in repository.list_items_for_course(s, cid)]


def _add_item(title, item_type, day, due=None, points=None):
    from sqlalchemy import text

    from academic_sync.db import repository
    from academic_sync.db.session import session_scope
    from academic_sync.models.domain import AcademicItem
    from academic_sync.models.enums import ItemStatus, ItemType
    from academic_sync.reconciliation.fingerprint import compute_fingerprint

    with session_scope() as s:
        cid = s.execute(text("SELECT id FROM courses WHERE course_code = 'BIO1010'")).scalar()
        t = ItemType(item_type)
        repository.upsert_academic_item(s, AcademicItem(id=uuid.uuid4().hex, course_id=cid, item_type=t, title=title, date=day, due_time=due,
                                                        status=ItemStatus.CLEAR, confidence=0.9, points=points,
                                                        fingerprint=compute_fingerprint(cid, t.value, title)))


def _reconcile(*flags):
    r = runner.invoke(app, ["d2l-reconcile", "--course", "BIO1010", "--json", *flags])
    assert r.exit_code == 0, r.stdout
    return json.loads(r.stdout)


# 11:59 PM Mountain on Dec 1 is 06:59 UTC on Dec 2.
LATE = "2026-12-02T06:59:00.000Z"


def test_missing_work_is_created_from_the_sites_own_record(data):
    _precheck(data,
              dropbox=[
                  {"Id": 11, "Name": "Lab Report 5", "DueDate": LATE, "Assessment": {"ScoreDenominator": 20}, "GradeItemId": 501},
                  {"Id": 12, "Name": "Late Submissions", "DueDate": LATE, "Assessment": {"ScoreDenominator": 0}},
                  {"Id": 13, "Name": "Essay 2: Evolution", "DueDate": "2026-12-05T07:00:00.000Z", "Assessment": {"ScoreDenominator": 50}},
              ],
              quizzes=[{"QuizId": 21, "Name": "Quiz 7", "DueDate": "2026-12-03T22:00:00.000Z", "GradeItemId": 601}],
              discussions=[{"TopicId": 31, "Name": "Week 14 Discussion", "ScoreOutOf": 10, "GradeItemId": 701}],
              grades=[{"GradeObjectIdentifier": "601", "GradeObjectName": "Quiz 7", "PointsDenominator": 15, "GradeObjectType": 1}])
    before = _reconcile()
    assert {u["title"] for u in before["unmatched"]} == {"Lab Report 5", "Late Submissions", "Essay 2: Evolution", "Quiz 7", "Week 14 Discussion"}
    assert before["added"] == [], "nothing is added without the flag"

    r = _reconcile("--add-missing")
    added = {a["title"]: a for a in r["added"]}
    assert set(added) == {"Lab Report 5", "Essay 2: Evolution", "Quiz 7"}
    assert added["Lab Report 5"] == {**added["Lab Report 5"], "item_type": "assignment", "date": "2026-12-01", "due_time": "23:59", "points": 20.0}
    # (Midnight in the class's zone: a day with no time.)
    assert added["Essay 2: Evolution"]["item_type"] == "paper" and added["Essay 2: Evolution"]["date"] == "2026-12-05" and added["Essay 2: Evolution"]["due_time"] is None
    # (A D2L quiz's points come from the grade book; 3:00 PM Mountain.)
    assert added["Quiz 7"] == {**added["Quiz 7"], "item_type": "quiz", "date": "2026-12-03", "due_time": "15:00", "points": 15.0}
    # A late folder and an undated discussion stay for the daily check to judge.
    assert {u["title"] for u in r["unmatched"]} == {"Late Submissions", "Week 14 Discussion"}

    items = {i.title: i for i in _items()}
    lab = items["Lab Report 5"]
    assert lab.date == date(2026, 12, 1) and lab.due_time == time(23, 59) and lab.points == 20
    assert lab.source_wording.startswith('D2L assignment folder "Lab Report 5", due Tue Dec 1, 11:59 PM, worth 20 points') or "Lab Report 5" in lab.source_wording

    # Again: nothing new, no doubles.
    again = _reconcile("--add-missing")
    assert again["added"] == []
    assert len([i for i in _items() if i.title == "Lab Report 5"]) == 1


def test_added_work_gets_instructions_and_a_hand_in_link_like_the_rest(data):
    _precheck(data, dropbox=[{"Id": 11, "Name": "Lab Report 5", "DueDate": LATE, "Assessment": {"ScoreDenominator": 20},
                              "CustomInstructions": {"Text": "Write up the enzyme lab using the template. Include all three trials."},
                              "KeaUrl": "https://school.example/d2l/lms/dropbox/user/folder_submit_files.d2l?db=11"}])
    r = _reconcile("--add-missing", "--fill-instructions", "--fill-links")
    assert [a["title"] for a in r["added"]] == ["Lab Report 5"]
    lab = next(i for i in _items() if i.title == "Lab Report 5")
    assert "enzyme lab" in (lab.description or "")
    assert lab.submission_url == "https://school.example/d2l/lms/dropbox/user/folder_submit_files.d2l?db=11"


def test_due_time_and_points_are_compared_and_fixed(data):
    _add_item("Essay 2: Evolution", "paper", date(2026, 12, 1), due=time(17, 0), points=40)
    _add_item("Homework 9", "assignment", date(2026, 12, 1), due=time(23, 59), points=10)
    _add_item("Quiz 7", "quiz", date(2026, 12, 1), due=time(9, 0), points=5)
    _precheck(data, dropbox=[{"Id": 13, "Name": "Essay 2: Evolution", "DueDate": LATE, "Assessment": {"ScoreDenominator": 50}},
                             {"Id": 14, "Name": "Homework 9", "DueDate": LATE, "Assessment": {"ScoreDenominator": 10}}],
              quizzes=[{"QuizId": 21, "Name": "Quiz 7", "DueDate": LATE, "KeaPoints": 15}])
    r = _reconcile()
    got = {(d["title"], d["field"]): (d["site"], d["calendar"]) for d in r["details"]}
    assert got == {("Essay 2: Evolution", "due_time"): ("23:59", "17:00"), ("Essay 2: Evolution", "points"): (50.0, 40.0)}, "a quiz's due time is its window, so it isn't compared"
    assert r["drift"] == [] and r["unmatched"] == []

    r = _reconcile("--fix-details")
    assert len(r["details_fixed"]) == 2
    essay = next(i for i in _items() if i.title == "Essay 2: Evolution")
    assert essay.due_time == time(23, 59) and essay.points == 50
    assert _reconcile()["details"] == []


def test_due_times_land_on_this_computers_clock_not_a_built_in_zone(data, monkeypatch):
    # A student in Eastern time: the site keeps 11:59 PM on Dec 1 as 04:59 UTC on Dec 2, and 1:00 AM on Dec 4 as 06:00
    # UTC. The engine once read every due time in Mountain time: 9:59 PM, and the second one a day early.
    monkeypatch.setenv("KEA_TZ", "America/New_York")
    _precheck(data, quizzes=[{"QuizId": 21, "Name": "Quiz 7", "DueDate": "2026-12-02T04:59:00.000Z"},
                             {"QuizId": 22, "Name": "Quiz 8", "DueDate": "2026-12-04T06:00:00.000Z"}])
    added = {a["title"]: (a["date"], a["due_time"]) for a in _reconcile("--add-missing")["added"]}
    assert added == {"Quiz 7": ("2026-12-01", "23:59"), "Quiz 8": ("2026-12-04", "01:00")}
    items = {i.title: i for i in _items()}
    assert items["Quiz 7"].date == date(2026, 12, 1) and items["Quiz 7"].due_time == time(23, 59)
    assert items["Quiz 8"].date == date(2026, 12, 4) and items["Quiz 8"].due_time == time(1, 0)
