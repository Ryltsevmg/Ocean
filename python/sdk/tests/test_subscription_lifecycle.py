"""Notification subscriptions retain runtime termination across registration and reads."""
from __future__ import annotations

import sys
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor

import pytest

from deepseek_harness import HarnessClient
from deepseek_harness.errors import TransportClosedError

_EMITTING_RUNTIME = (
    sys.executable, "-u", "-c",
    'import json, sys\n'
    'for line in sys.stdin:\n'
    '    msg = json.loads(line)\n'
    '    if msg.get("method") == "shutdown":\n'
    '        print(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": {}}), flush=True)\n'
    '        break\n'
    '    print(json.dumps({"jsonrpc": "2.0", "method": "tick", "params": {"value": 1}}), flush=True)\n'
    '    print(json.dumps({"jsonrpc": "2.0", "id": "ping-1", "method": "ping", "params": {"value": 1}}), flush=True)\n',
)


def _parked_reader(read: Callable[[], object]) -> tuple[threading.Thread, list[object]]:
    """Start an unbounded read on a daemon thread; a lost wake must fail the test, not hang it."""
    outcome: list[object] = []
    parked = threading.Event()

    def run() -> None:
        parked.set()
        try:
            outcome.append(read())
        except BaseException as error:
            outcome.append(error)

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    assert parked.wait(timeout=5)
    return thread, outcome


def _settle(thread: threading.Thread, outcome: list[object]) -> object:
    thread.join(timeout=5)
    assert not thread.is_alive(), "read did not settle"
    result = outcome[0]
    if isinstance(result, BaseException):
        raise result
    return result


def _exiting_client() -> HarnessClient:
    return HarnessClient(_launch_args=(
        sys.executable, "-u", "-c",
        'import sys; sys.stdin.readline(); print(\'{"jsonrpc":"2.0","method":"tick","params":{"value":1}}\')',
    ))


def _await_eof(client: HarnessClient) -> None:
    client.notify("exit")
    reader = client._reader_thread
    assert reader is not None
    reader.join(timeout=5)
    assert not reader.is_alive()


def test_subscriptions_created_after_eof_keep_rejecting() -> None:
    client = _exiting_client()
    try:
        client.start()
        _await_eof(client)
        subscription = client.subscribe_notifications()
        for _ in range(2):
            with pytest.raises(TransportClosedError, match="stdout closed"):
                subscription.next(timeout_seconds=0.1)
        assert not client._notification_subscribers
    finally:
        client.close()


def test_eof_preserves_delivered_notifications_before_the_terminal_error() -> None:
    client = _exiting_client()
    subscription = client.subscribe_notifications()
    try:
        client.start()
        _await_eof(client)
        assert subscription.next(timeout_seconds=0.1).payload == {"value": 1}
        for _ in range(2):
            with pytest.raises(TransportClosedError):
                subscription.drain(lambda _notification: pytest.fail("unexpected notification"))
    finally:
        client.close()


def test_close_before_start_releases_existing_and_late_waiters() -> None:
    client = _exiting_client()
    subscription = client.subscribe_notifications()
    with ThreadPoolExecutor(max_workers=1) as executor:
        pending = executor.submit(subscription.next, timeout_seconds=1)
        client.close()
        with pytest.raises(TransportClosedError):
            pending.result(timeout=2)
    for handle in (subscription, client.subscribe_notifications()):
        for _ in range(2):
            with pytest.raises(TransportClosedError):
                handle.next(timeout_seconds=0.1)
    assert not client._notification_subscribers


def test_explicit_restart_keeps_old_subscriptions_terminal() -> None:
    client = _exiting_client()
    previous = client.subscribe_notifications()
    client.close()
    try:
        client.start()
        subscription = client.subscribe_notifications()
        _await_eof(client)
        assert subscription.next(timeout_seconds=0.1).method == "tick"
        with pytest.raises(TransportClosedError):
            previous.next(timeout_seconds=0.1)
    finally:
        client.close()


def test_explicit_close_releases_a_parked_reader_and_keeps_raising() -> None:
    client = HarnessClient()
    subscription = client.subscribe_notifications()
    thread, outcome = _parked_reader(subscription.next)
    subscription.close()
    with pytest.raises(TransportClosedError, match="notification subscription closed"):
        _settle(thread, outcome)
    client.close()
    for _ in range(2):
        with pytest.raises(TransportClosedError, match="notification subscription closed"):
            subscription.next(timeout_seconds=0.1)
    assert not client._notification_subscribers


def test_restart_keeps_the_previous_process_out_of_global_queues() -> None:
    client = HarnessClient(_launch_args=_EMITTING_RUNTIME)
    try:
        client.start()
        client.close()
        client.start()
        client.notify("emit")
        thread, outcome = _parked_reader(client.next_notification)
        notification = _settle(thread, outcome)
        thread, outcome = _parked_reader(client.next_request)
        request = _settle(thread, outcome)
        assert notification.method == "tick"
        assert request.method == "ping"
    finally:
        client.close()
