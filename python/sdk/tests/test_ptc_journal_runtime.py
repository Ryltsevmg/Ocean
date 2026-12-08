"""Python SDK projection of a nested PTC journal failure in a built POSIX CLI process."""
from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
from collections.abc import Callable
import threading
from concurrent.futures import Future
from pathlib import Path
from time import monotonic
from typing import TypeVar

import pytest

from deepseek_harness import DeepSeekHarness, Notification


_T = TypeVar("_T")


def _start_call(action: Callable[[], _T], stage: str) -> tuple[threading.Thread, Future[_T]]:
    result: Future[_T] = Future()

    def call() -> None:
        try:
            result.set_result(action())
        except BaseException as error:
            result.set_exception(error)

    thread = threading.Thread(target=call, daemon=True, name=f"ptc-journal-sdk-{stage}")
    thread.start()
    return thread, result


class _CleanupError(RuntimeError):
    def __init__(self, root: Path, causes: list[tuple[str, BaseException]]) -> None:
        self.causes = tuple(causes)
        details = "; ".join(f"{stage}: {error!r}" for stage, error in causes)
        super().__init__(f"SDK fixture cleanup not confirmed for {root}: {details}")


def _cleanup(root: Path, close: Callable[[], None] | None, run: tuple[threading.Thread, Future] | None,
             primary: BaseException | None, timeout: float = 60, clock: Callable[[], float] = monotonic) -> None:
    deadline = clock() + timeout
    errors: list[tuple[str, BaseException]] = []

    def join(stage: str, call: tuple[threading.Thread, Future]) -> None:
        thread, future = call
        thread.join(timeout=max(0, deadline - clock()))
        if thread.is_alive():
            raise TimeoutError(f"{stage} thread did not finish; retained {root}")
        future.result(timeout=0)

    if close is not None:
        try:
            join("close", _start_call(close, "close"))
        except BaseException as error:
            errors.append(("close", error))
    if run is not None:
        try:
            join("run", run)
        except BaseException as error:
            if error is not primary:
                errors.append(("run", error))
    if not errors:
        try:
            shutil.rmtree(root)
        except OSError as error:
            errors.append(("directory", error))
    if errors:
        if primary is not None:
            errors.insert(0, ("scenario", primary))
        raise _CleanupError(root, errors)


@pytest.mark.skipif(os.name != "posix", reason="uses POSIX env -i for an isolated SDK runtime")
@pytest.mark.parametrize("fault", [False, True], ids=["policy-control", "settle-append-failure"])
def test_ptc_journal_result_reaches_python_sdk(fault: bool) -> None:
    repo = Path(__file__).resolve().parents[3]
    binary = repo / "apps/cli/lib/bin.js"
    node_path = shutil.which("node")
    if node_path is None or not binary.is_file():
        pytest.skip("requires Node and the built Ocean CLI")
    node = Path(node_path).resolve()
    env_tool = shutil.which("env", path=os.defpath)
    assert env_tool is not None, "requires POSIX env"
    plugin = repo / "packages/sdk/client/tests/fixtures/ptc-journal/plugin.mjs"
    runtime = repo / "packages/ptc-runtime/ptc-runtime-node/lib/index.js"
    executor = repo / "packages/core/tool-executor-ptc/lib/index.js"
    assert all(path.is_file() for path in (plugin, runtime, executor))
    root = Path(tempfile.mkdtemp(prefix="ocean-python-ptc-journal-"))
    session_id = "python-ptc-" + ("fault" if fault else "control")
    harness = None
    worker = None
    try:
        home, ocean_home, cwd = (root / key for key in ("home", "ocean", "workspace"))
        for directory in (home, ocean_home, cwd):
            directory.mkdir()
        patch = root / "runtime.patch.yml"
        patch.write_text(json.dumps([
            {"id": key, "disabled": True} for key in ("llm-deepseek", "llm-retry", "tool-executor-native")
        ] + [{"insert": [
            {"id": "ptc-runtime", "name": runtime.as_uri()},
            {"id": "tool-executor-ptc", "name": executor.as_uri()},
            {"id": "sdk-ptc-journal-fixture", "name": plugin.as_uri(), "config": {"sessionId": session_id, "fault": fault}},
        ]}]), encoding="utf-8")
        # HarnessConfig.env overlays inherited variables. Select a clean built CLI
        # launch for this wire test, not the SDK's packaged executable resolver.
        harness = DeepSeekHarness(
            cwd=str(cwd), runtime_cwd=str(cwd), provider="ptc-fixture", model="local",
            initialize_timeout_seconds=60, request_timeout_seconds=60, shutdown_timeout_seconds=15,
            _launch_args=(str(Path(env_tool).resolve()), "-i", f"HOME={home}", f"OCEAN_HOME={ocean_home}",
                          f"PATH={node.parent}{os.pathsep}{os.defpath}", f"TMPDIR={root}", "OCEAN_TELEMETRY_DISABLED=1",
                          str(node), str(binary), "--profile", "sdk-minimal", "--patch", str(patch)),
        )
        session = harness.start_session(session_id)
        observed: list[Notification] = []
        worker = _start_call(lambda: session.run("Run the fixture operation once.", on_notification=observed.append), "run")
        result = worker[1].result(timeout=90)
        assert (result.session_id, result.final_response, result.finish_reason) == (session_id, "Fixture turn complete.", "completed")
        content = [{"type": "text", "text": "Outcome unknown. Check the affected state before retrying."}] if fault else []
        witness = (cwd / "journal-witness.jsonl").read_text(encoding="utf-8").splitlines()
        assert [json.loads(line) for line in witness] == ["body", "settle-attempt", "post-block", {"modelContent": content}]
        call_id = "sdk-ptc-call"
        dispatches = [e for e in result.events if e["type"] in {"tool/ptc-dispatch-start", "tool/ptc-dispatch"}]
        assert [(e["type"], e["data"]["rootCallId"], e["data"]["name"]) for e in dispatches] == [
            (t, call_id, "fixture_leaf") for t in (["tool/ptc-dispatch-start"] if fault else ["tool/ptc-dispatch-start", "tool/ptc-dispatch"])
        ]
        if not fault:
            assert dispatches[1]["data"]["isError"] is False
        target, = [e for e in result.events if e["type"] == "tool/result" and e["data"]["message"]["toolCallId"] == call_id]
        message_id = target["data"]["message"]["id"]
        assert isinstance(message_id, str) and message_id
        assert target["data"] == {
            "turn": 1, "step": 1, "message": {"id": message_id, "role": "tool", "source": {"kind": "tool", "callId": call_id},
                                              "toolCallId": call_id, "isError": True, "content": content},
            "error": {"name": "HarnessError", "code": "PTC_DISPATCH_LOG_FAILED"} if fault else {"name": "Fixture", "code": "PRIVATE_POST_POLICY"},
        }
        for notifications in (observed, result.notifications):
            assert [n.payload["event"] for n in notifications if n.method == "session.event"
                    and n.payload["sessionId"] == session_id and n.payload["event"]["seq"] == target["seq"]] == [target]
    finally:
        _cleanup(root, None if harness is None else harness.close, worker, sys.exc_info()[1])


@pytest.mark.parametrize("close_mode", ["success", "error", "pending"])
def test_cleanup_retains_workspace_and_causes_while_run_is_active(tmp_path: Path, close_mode: str) -> None:
    release = threading.Event()
    entered = threading.Event()
    close_threads: list[threading.Thread] = []
    primary = AssertionError("fixture scenario failed")
    shutdown = RuntimeError("fixture shutdown failed")
    worker = _start_call(release.wait, "held-run")

    def close() -> None:
        close_threads.append(threading.current_thread())
        entered.set()
        if close_mode == "error":
            raise shutdown
        if close_mode == "pending":
            release.wait()

    try:
        # Advance only the cleanup clock at the run join. Ordinary close still gets
        # its full join budget; a held call cannot finish before release.
        clock = iter([0.0, 0.0, 5.0]).__next__
        with pytest.raises(_CleanupError) as caught:
            _cleanup(tmp_path, close, worker, primary, timeout=0 if close_mode == "pending" else 5, clock=clock)
        causes = dict(caught.value.causes)
        assert causes["scenario"] is primary and isinstance(causes["run"], TimeoutError)
        if close_mode == "error":
            assert causes["close"] is shutdown
        elif close_mode == "pending":
            assert isinstance(causes["close"], TimeoutError)
        else:
            assert "close" not in causes
        assert tmp_path.is_dir() and str(tmp_path) in str(caught.value)
    finally:
        release.set()
        assert entered.wait(5)
        worker[0].join(5)
        for thread in close_threads:
            thread.join(5)
        assert len(close_threads) == 1 and not close_threads[0].is_alive() and not worker[0].is_alive()
