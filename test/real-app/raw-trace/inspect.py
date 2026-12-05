"""Verify fixture content while leaving each original trace archive untouched."""

import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import sys
import zipfile


def inspect_fixture(archive, fixture_dir, producer, status, origin, asset_origin, authorization, real_app=False):
    if not __debug__:
        raise RuntimeError("run the fixture inspector with assertions enabled")
    shared = Path(__file__).resolve().parents[2] / "spikes/native-trace-paths/inspect.py"
    inspected = runpy.run_path(str(shared))["inspect"](archive, fixture_dir, producer)
    assert inspected["actions"]["browser"]["goto"] == 1, "expected one real navigation"
    assert inspected["actions"]["browser"]["click"] == 2, "expected two real clicks"
    assert inspected["snapshots"]["frame-snapshot"] > 0, "expected DOM snapshots"
    paths = inspected["paths"]
    fields = ["runner.before.stack[].file", "runner.error.stack[].file", "stacks.files[]"]
    # A runner deadline can report the stack on the final error without an action error stack.
    if not (real_app and status == "timedOut"):
        fields.append("runner.after.error.stack")
    for field in fields:
        assert paths.get(field, {}).get("absolute", 0) > 0, f"expected path in {field}"

    expected_responses = {
        origin + "/": b"id=\"details\"",
        origin + "/details": b'{"receipt":"Order details: verified"}',
        asset_origin + "/badge": b'{"badge":"Partner badge"}',
    }
    titles = ["Open the order", "Load order details and badge", "Finalize the order"]
    with zipfile.ZipFile(archive) as trace:
        source = (Path(fixture_dir) / "ordinary-case.spec.mjs").read_bytes()
        sources = [name for name in trace.namelist() if name.startswith(("src/", "resources/src@"))]
        assert any(trace.read(name) == source for name in sources), "expected exact fixture bytes in a native source member"
        events = [json.loads(line) for line in trace.read("test.trace").splitlines()]
        steps = [event.get("title") for event in events if event["type"] == "before" and event.get("method") == "test.step"]
        assert steps == titles, "expected the three ordinary steps in order"
        failures = [event["message"] for event in events if event["type"] == "error"]
        marker = "Order dispatched" if status == "failed" else "Test timeout of 3500ms exceeded."
        assert any(marker in re.sub(r"\x1b\[[0-9;]*m", "", message) for message in failures), "unexpected native failure"

        matched = set()
        for name in trace.namelist():
            if not name.endswith(".network"):
                continue
            for line in trace.read(name).splitlines():
                snapshot = json.loads(line)["snapshot"]
                request = snapshot["request"]
                url = request["url"]
                headers = [header["value"] for header in request["headers"] if header["name"].lower() == "authorization"]
                assert headers == ([authorization] if url == origin + "/details" else []), "unexpected recorded authorization"
                if url not in expected_responses:
                    continue
                assert url not in matched and request["method"] == "GET", "unexpected duplicate or method"
                response = snapshot["response"]
                assert response["status"] == 200, "expected actual successful fixture response"
                resource = response["content"]["_file"]
                assert resource.startswith("resources/"), "expected packaged response member"
                body = trace.read(resource)
                assert expected_responses[url] in body, "expected original recorded response body"
                matched.add(url)
        assert matched == set(expected_responses), "expected recorded primary, authorized and cross-origin responses"
    assert inspected["sha256"] == hashlib.sha256(archive.read_bytes()).hexdigest(), "original archive changed"
    return {key: inspected[key] for key in ("bytes", "sha256", "producer", "format", "members", "actions", "paths")} | {
        "namedSteps": len(titles),
        "nativeFixtureSource": True,
        "fixtureResponseBodies": len(matched),
        "syntheticAuthorizationRequests": 1,
        "origins": 2,
    }


if __name__ == "__main__":
    print(json.dumps(inspect_fixture(Path(sys.argv[1]), *sys.argv[2:], os.environ["RAW_TRACE_FIXTURE_AUTHORIZATION"],
                                    real_app=os.environ.get("RAW_TRACE_REAL_APP") == "1")))
