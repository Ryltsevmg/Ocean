"""Team records across two built SDK processes with a local scripted model."""
import json
from pathlib import Path

from test_commands_runtime import _Completion, _SESSION_ID, _of_type, _read_events, _runtime

ROOT = Path(__file__).resolve().parents[3]
PATCH = ROOT / "apps/cli/config/examples/team-mode.yml"


def test_team_task_survives_pause_and_sdk_restart(tmp_path: Path) -> None:
    recording = ROOT / "snapshots/sdk/team-default-enabled/session.v4.jsonl"
    [expected] = [row["data"]["task"] for row in map(json.loads, recording.read_text(encoding="utf-8").splitlines())
                  if row["type"] == "team/task"]
    first = [
        _Completion("", tool_call=("team_task_create", {key: expected[key] for key in ("subject", "description")})),
        _Completion("", tool_call=("team_pause", {"paused": True})),
        _Completion("PAUSED"),
    ]
    with _runtime(tmp_path, first, capture_patch=PATCH) as runtime:
        session = runtime.harness.start_session(_SESSION_ID)
        result = runtime.call(session.run, "Create the shared task and pause the team.")
        assert result.final_response == "PAUSED"
        assert [event["data"]["task"] for event in _of_type(result.events, "team/task")] == [expected]
    before = _read_events(runtime.logs)
    [log] = list(runtime.logs.rglob("session*.jsonl"))
    prefix = log.read_bytes()
    assert [row["data"]["paused"] for row in _of_type(before, "team/pause")] == [True]

    second = [
        _Completion("", tool_call=("team_task_get", {"task_id": expected["id"]})),
        _Completion("", tool_call=("team_pause", {"paused": False})),
        _Completion("RESUMED"),
    ]
    with _runtime(tmp_path, second, capture_patch=PATCH) as resumed:
        session = resumed.call(resumed.harness.resume_session, _SESSION_ID)
        assert resumed.model.captured() == []
        result = resumed.call(session.run, "Inspect the saved task and resume the team.")
        assert result.final_response == "RESUMED"
        read, resume = _of_type(result.events, "tool/result")
        assert expected["subject"] in json.dumps(read["data"]["message"]["content"])
        assert not any(row["data"]["message"]["isError"] for row in (read, resume))
    assert log.read_bytes().startswith(prefix)
    after = _read_events(resumed.logs)
    assert _of_type(after, "team/task") == _of_type(before, "team/task")
    assert [row["data"]["paused"] for row in _of_type(after, "team/pause")] == [True, False]


def test_resumed_draft_rejects_stale_submission_and_self_review(tmp_path: Path) -> None:
    submission = {
        "task_id": "task-1", "expected_task_revision": 2, "expected_draft_revision": 0,
        "snapshot": "Checked both limits",
    }
    first = [
        _Completion("", tool_call=("team_task_create", {"subject": "Bounds", "description": "Check both limits"})),
        _Completion("", tool_call=("team_task_update", {"task_id": "task-1", "expected_revision": 1, "action": "claim"})),
        _Completion("", tool_call=("team_draft_submit", submission)),
        _Completion("SUBMITTED"),
    ]
    with _runtime(tmp_path, first, capture_patch=PATCH) as runtime:
        session = runtime.harness.start_session(_SESSION_ID)
        result = runtime.call(session.run, "Claim the bounds task and submit the result.")
        [submitted] = _of_type(result.events, "team/draft")
        fact = submitted["data"]["fact"]
        assert fact["kind"] == "submit"
        assert fact["draft"]["authorId"] == _SESSION_ID
        assert fact["draft"]["revision"] == 1
        assert fact["draft"]["snapshot"] == submission["snapshot"]
    before = _read_events(runtime.logs)
    second = [
        _Completion("", tool_call=("team_draft_submit", {**submission, "snapshot": "Stale replacement"})),
        _Completion("", tool_call=("team_draft_assign_reviewer", {
            "task_id": "task-1", "expected_task_revision": 2, "expected_draft_revision": 1,
            "expected_assignment_revision": 0, "reviewer": "lead",
        })),
        _Completion("", tool_call=("team_draft_get", {"task_id": "task-1"})),
        _Completion("CHECKED"),
    ]
    with _runtime(tmp_path, second, capture_patch=PATCH) as resumed:
        session = resumed.call(resumed.harness.resume_session, _SESSION_ID)
        result = resumed.call(session.run, "Check the revision and independent review requirements.")
        stale, review, read = [row["data"]["message"] for row in _of_type(result.events, "tool/result")]
        assert stale["isError"] and "stale team draft" in json.dumps(stale["content"])
        assert review["isError"] and "another author" in json.dumps(review["content"])
        assert not read["isError"] and submission["snapshot"] in json.dumps(read["content"])
        assert not _of_type(result.events, "team/draft")
    assert _of_type(_read_events(resumed.logs), "team/draft") == _of_type(before, "team/draft")
