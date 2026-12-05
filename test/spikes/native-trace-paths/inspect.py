"""Summarize original trace members and path-bearing fields without emitting paths."""

import collections
import hashlib
import json
import pathlib
import re
import sys
import zipfile


def inspect(archive, repo, expected_version="1.64.1"):
    absolute = re.compile(r"(?<![a-zA-Z0-9/])(?:file://)?/(?:Volumes|Users|private/var|var/folders|home|tmp|opt|mnt|workspaces)/[^\s<>]+")
    fixture = "ordinary-case.spec.mjs"
    safe_types = {
        "before", "after", "error", "context-options", "frame-snapshot", "resource-snapshot",
        "screencast-frame", "log", "console", "event", "input", "stdout", "stderr",
    }
    counts = collections.defaultdict(collections.Counter)
    actions = collections.defaultdict(collections.Counter)
    snapshots = collections.Counter()
    records = collections.Counter()
    versions = set()
    start_options = set()
    members = collections.Counter()
    resources = collections.Counter()
    expected_browser_actions = {"goto", "click", "waitForSelector", "expect"}

    def classify(text, location):
        if repo in text or absolute.search(text):
            counts[location]["absolute"] += 1
        if fixture in text:
            counts[location]["fixture"] += 1
        if "/node_modules/playwright" in text:
            counts[location]["peer"] += 1
        if "fixture-label.ts" in text:
            counts[location]["stepLabel"] += 1

    def walk(value, location, depth=0):
        assert depth < 128, "fixture trace exceeds inspection depth"
        if isinstance(value, str):
            classify(value, location)
        elif isinstance(value, list):
            for child in value:
                walk(child, location + "[]", depth + 1)
        elif isinstance(value, dict):
            for key, child in value.items():
                if repo in key or absolute.search(key):
                    classify(key, location + ".<key>")
                    key = "<path-key>"
                walk(child, location + "." + key, depth + 1)

    def group(name):
        if name == "test.trace":
            return "runner"
        if name.endswith(".trace"):
            return "browser"
        if name.endswith(".stacks"):
            return "stacks"
        if name.endswith(".network"):
            return "network"
        if name.startswith("src/") or name.startswith("resources/src@"):
            return "source"
        if name.startswith("attachments/"):
            return "attachment"
        if name.startswith("resources/"):
            return "resource"
        return "other"

    archive_bytes = archive.read_bytes()
    with zipfile.ZipFile(archive) as trace:
        assert trace.testzip() is None, "invalid CRC in an original trace"
        for member in trace.infolist():
            stream = group(member.filename)
            members[stream] += 1
            classify(member.filename, stream + ".memberName")
            assert member.file_size <= 8 * 1024 * 1024, "unexpected fixture member size"
            raw = trace.read(member)
            if stream in {"source", "attachment", "resource", "other"}:
                if raw.startswith(b"\xff\xd8") or raw.startswith(b"\x89PNG"):
                    resources["image"] += 1
                    continue
                text = raw.decode("utf8", errors="replace")
                for label, marker in (("html", "id=\"review\""), ("fixtureSource", "ordinary assertion failure"),
                                      ("syntheticAttachment", "synthetic trace attachment")):
                    if marker in text:
                        resources[label] += 1
                classify(text, stream + ".memberBody")
                continue
            for line in raw.splitlines():
                if not line.strip():
                    continue
                record = json.loads(line)
                records[stream] += 1
                kind = record.get("type") if isinstance(record, dict) else None
                label = kind if kind in safe_types else "record"
                walk(record, stream if stream == "stacks" else stream + "." + label)
                if kind == "context-options":
                    versions.add(record["playwrightVersion"])
                    start_options.add(record["version"])
                if kind == "before":
                    method = record.get("method")
                    if method in expected_browser_actions:
                        actions[stream][method] += 1
                if kind in {"frame-snapshot", "resource-snapshot", "screencast-frame"}:
                    snapshots[kind] += 1
    assert versions == {expected_version} and start_options == {10}, "unexpected original producer or format"
    assert archive.read_bytes() == archive_bytes, "read-only inspection changed the trace"
    return {
        "bytes": len(archive_bytes),
        "sha256": hashlib.sha256(archive_bytes).hexdigest(),
        "producer": sorted(versions),
        "format": sorted(start_options),
        "members": dict(sorted(members.items())),
        "paths": {key: dict(sorted(count.items())) for key, count in sorted(counts.items()) if count},
        "actions": {key: dict(count) for key, count in actions.items()},
        "records": dict(records),
        "snapshots": dict(snapshots),
        "resources": dict(resources),
    }


if __name__ == "__main__":
    print(json.dumps(inspect(pathlib.Path(sys.argv[1]), sys.argv[2])))
