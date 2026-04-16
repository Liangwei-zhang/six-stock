from __future__ import annotations

import tempfile
import unittest


try:
    from tradingagents.service.execution_trace import (
        ExecutionTraceArtifactManager,
        build_job_trace_uri,
    )

    EXECUTION_TRACE_AVAILABLE = True
    EXECUTION_TRACE_IMPORT_ERROR = None
except ModuleNotFoundError as exc:
    EXECUTION_TRACE_AVAILABLE = False
    EXECUTION_TRACE_IMPORT_ERROR = str(exc)


@unittest.skipUnless(
    EXECUTION_TRACE_AVAILABLE,
    f"execution trace tests require service dependencies: {EXECUTION_TRACE_IMPORT_ERROR}",
)
class ExecutionTraceTests(unittest.TestCase):
    def test_manager_appends_and_loads_request_events(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            manager = ExecutionTraceArtifactManager(temp_dir)
            manager.append_event(
                request_id="req/trace-1",
                event="analysis_started",
                source="executor",
                data={"ticker": "NVDA", "selected_analysts": ["market", "news"]},
            )
            manager.append_event(
                request_id="req/trace-1",
                event="analysis_completed",
                source="executor",
                data={"final_action": "BUY", "duration_ms": 12},
            )

            events = manager.load_events("req/trace-1")

        self.assertEqual(len(events), 2)
        self.assertEqual(events[0]["event"], "analysis_started")
        self.assertEqual(events[0]["data"]["ticker"], "NVDA")
        self.assertEqual(events[1]["event"], "analysis_completed")
        self.assertEqual(events[1]["data"]["final_action"], "BUY")
        self.assertEqual(build_job_trace_uri("req/trace-1"), "/jobs/by-request/req%2Ftrace-1/trace")