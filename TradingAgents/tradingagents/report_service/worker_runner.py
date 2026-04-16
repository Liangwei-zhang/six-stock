from __future__ import annotations

import importlib
import json
import sys
from pathlib import Path


def _load_executor(executor_path: str):
    module_name, function_name = executor_path.split(":", maxsplit=1)
    module = importlib.import_module(module_name)
    return getattr(module, function_name)


def main() -> int:
    if len(sys.argv) not in {3, 4}:
        raise SystemExit(
            "usage: python -m tradingagents.report_service.worker_runner <request-file> <output-file> [executor-path]"
        )

    request_file = Path(sys.argv[1])
    output_file = Path(sys.argv[2])
    executor_path = (
        sys.argv[3]
        if len(sys.argv) == 4
        else "tradingagents.report_service.executor:execute_analysis_to_payload"
    )

    request_payload = json.loads(request_file.read_text(encoding="utf-8"))
    executor = _load_executor(executor_path)
    result_payload = executor(request_payload)
    output_file.write_text(
        json.dumps(result_payload, sort_keys=True),
        encoding="utf-8",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())