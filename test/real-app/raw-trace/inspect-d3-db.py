"""Read only the isolated App's ordinary report and the source registration projection."""

import json
import sqlite3
import sys
from pathlib import Path

db, run = sys.argv[1:]
with sqlite3.connect(Path(db).resolve().as_uri() + "?mode=ro", uri=True) as connection:
    connection.row_factory = sqlite3.Row

    def rows(query):
        return [dict(row) for row in connection.execute(query, (run,))]

    signals = rows("""SELECT seq, test_id AS testId, project, retry, parallel_index AS parallelIndex,
                   worker_index AS workerIndex, status, expected_status AS expectedStatus,
                   profile_name AS profile, attachments FROM run_signals WHERE run_id=? ORDER BY seq""")
    for signal in signals:
        signal["attachments"] = json.loads(signal["attachments"] or "[]")

    print(json.dumps({
        "runs": rows("""SELECT id, status, workers, playwright_version AS playwrightVersion,
                     package_version AS packageVersion, totals FROM runs WHERE id=?"""),
        "projects": rows("""SELECT project, kernel_major AS major, kernel_build AS build,
                         chromium_version AS chromium, mode FROM run_projects WHERE run_id=?"""),
        "signals": signals,
        "writer": rows("""SELECT account_id IS NOT NULL AS signedIn, workspace_id AS workspace,
                       context_id AS context, length(boot_id)>0 AS bootBound FROM raw_trace_writers WHERE run_id=?"""),
        "sources": rows("""SELECT r.seq, s.test_id AS testId, s.project, s.retry, s.parallel_index AS parallelIndex,
                        s.worker_index AS workerIndex, s.status, s.expected_status AS expectedStatus, s.revoked,
                        typeof(r.declaration)='blob' AND length(r.declaration)>28 AS sealed
                        FROM raw_trace_sources r JOIN raw_trace_signals s ON s.run_id=r.run_id AND s.seq=r.seq
                        WHERE r.run_id=? ORDER BY r.seq"""),
        "hosted": rows("SELECT count(*) AS total FROM raw_trace_objects WHERE run_id=?")[0]["total"],
        "m3": {
            table: connection.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
            for table in ("failure_capture_grants", "failure_captures", "failure_capture_usages",
                          "failure_capture_stages", "failure_capture_signals", "failure_capture_bindings",
                          "failure_capture_file_sources")
        },
    }))
