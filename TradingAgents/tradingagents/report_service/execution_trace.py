from __future__ import annotations

from datetime import datetime, timezone
import json
import logging
from pathlib import Path
import threading
from typing import Any, Mapping
from urllib.parse import quote

from langchain_core.callbacks import BaseCallbackHandler
from langchain_core.messages import AIMessage
from langchain_core.outputs import LLMResult


logger = logging.getLogger(__name__)

TRACE_JSON_CONTENT_TYPE = "application/json; charset=utf-8"
_TRACE_FILE_NAME = "trace.jsonl"
_PREVIEW_CHAR_LIMIT = 1200
_MAX_COLLECTION_ITEMS = 6
_MAX_MAPPING_ITEMS = 20
_MAX_NORMALIZE_DEPTH = 4


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _safe_request_id_path(request_id: str) -> str:
    return quote(request_id, safe="")


def build_job_trace_uri(request_id: str) -> str:
    encoded_request_id = quote(request_id, safe="")
    return f"/jobs/by-request/{encoded_request_id}/trace"


def _truncate_text(value: str | None, *, max_chars: int = _PREVIEW_CHAR_LIMIT) -> str | None:
    if value is None:
        return None

    normalized = value.strip()
    if not normalized:
        return None
    if len(normalized) <= max_chars:
        return normalized
    return normalized[: max_chars - 3].rstrip() + "..."


def _normalize_json_value(value: Any, *, depth: int = 0) -> Any:
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return _truncate_text(value)
    if depth >= _MAX_NORMALIZE_DEPTH:
        return _truncate_text(str(value))
    if isinstance(value, Mapping):
        normalized: dict[str, Any] = {}
        for index, (key, item) in enumerate(value.items()):
            if index >= _MAX_MAPPING_ITEMS:
                break
            normalized[str(key)] = _normalize_json_value(item, depth=depth + 1)
        return normalized
    if isinstance(value, (list, tuple, set)):
        return [
            _normalize_json_value(item, depth=depth + 1)
            for item in list(value)[:_MAX_COLLECTION_ITEMS]
        ]
    return _truncate_text(str(value))


def _stringify_content(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, str):
        return _truncate_text(value)
    if isinstance(value, Mapping):
        if "text" in value:
            return _stringify_content(value.get("text"))
        if "content" in value:
            return _stringify_content(value.get("content"))
        return _truncate_text(
            json.dumps(
                _normalize_json_value(value),
                ensure_ascii=False,
                separators=(",", ":"),
                sort_keys=True,
            )
        )
    if isinstance(value, (list, tuple, set)):
        parts = []
        for item in list(value)[:_MAX_COLLECTION_ITEMS]:
            preview = _stringify_content(item)
            if preview:
                parts.append(preview)
        if not parts:
            return None
        return _truncate_text("\n".join(parts))
    return _truncate_text(str(value))


def build_trace_runtime_config_excerpt(runtime_config: Mapping[str, Any]) -> dict[str, Any]:
    excerpt: dict[str, Any] = {}
    for key in (
        "llm_provider",
        "deep_think_llm",
        "quick_think_llm",
        "output_language",
        "max_debate_rounds",
        "max_risk_discuss_rounds",
    ):
        value = runtime_config.get(key)
        if value not in {None, ""}:
            excerpt[key] = value

    data_vendors = runtime_config.get("data_vendors")
    if isinstance(data_vendors, Mapping) and data_vendors:
        excerpt["data_vendors"] = {
            str(key): str(value)
            for key, value in data_vendors.items()
            if value not in {None, ""}
        }

    tool_vendors = runtime_config.get("tool_vendors")
    if isinstance(tool_vendors, Mapping) and tool_vendors:
        excerpt["tool_vendors"] = {
            str(key): str(value)
            for key, value in tool_vendors.items()
            if value not in {None, ""}
        }

    return excerpt


def _serialized_name(serialized: Mapping[str, Any] | None) -> str | None:
    if not isinstance(serialized, Mapping):
        return None

    name = serialized.get("name")
    if isinstance(name, str) and name.strip():
        return name.strip()

    identifier = serialized.get("id")
    if isinstance(identifier, list) and identifier:
        tail = identifier[-1]
        if isinstance(tail, str) and tail.strip():
            return tail.strip()

    return None


def _message_preview(messages: list[list[Any]]) -> list[dict[str, Any]]:
    previews: list[dict[str, Any]] = []
    for batch in messages[:1]:
        for message in batch[:_MAX_COLLECTION_ITEMS]:
            previews.append(
                {
                    "type": getattr(message, "type", message.__class__.__name__),
                    "content": _stringify_content(getattr(message, "content", message)),
                }
            )
    return previews


def _generation_preview(response: LLMResult) -> tuple[str | None, Any]:
    try:
        generation = response.generations[0][0]
    except (AttributeError, IndexError, TypeError):
        return None, None

    usage_metadata = None
    preview = None

    text_value = getattr(generation, "text", None)
    if isinstance(text_value, str) and text_value.strip():
        preview = _truncate_text(text_value)

    message = getattr(generation, "message", None)
    if preview is None and message is not None:
        preview = _stringify_content(getattr(message, "content", None))
    if isinstance(message, AIMessage) and getattr(message, "usage_metadata", None):
        usage_metadata = _normalize_json_value(message.usage_metadata)

    llm_output = getattr(response, "llm_output", None)
    if usage_metadata is None and isinstance(llm_output, Mapping):
        token_usage = llm_output.get("token_usage")
        if token_usage is not None:
            usage_metadata = _normalize_json_value(token_usage)

    return preview, usage_metadata


class ExecutionTraceArtifactManager:
    def __init__(self, base_dir: str) -> None:
        resolved_dir = Path(base_dir).expanduser()
        if not resolved_dir.is_absolute():
            resolved_dir = (Path.cwd() / resolved_dir).resolve()
        self._base_dir = resolved_dir
        self._lock = threading.Lock()

    def trace_path(self, request_id: str) -> Path:
        return self._base_dir / "requests" / _safe_request_id_path(request_id) / _TRACE_FILE_NAME

    def append_event(
        self,
        *,
        request_id: str,
        event: str,
        data: Mapping[str, Any] | None = None,
        source: str | None = None,
    ) -> dict[str, Any] | None:
        record: dict[str, Any] = {
            "timestamp": _utc_now_iso(),
            "event": event,
            "data": _normalize_json_value(data or {}),
        }
        if source is not None:
            record["source"] = source

        encoded = json.dumps(record, separators=(",", ":"), sort_keys=True)
        trace_path = self.trace_path(request_id)

        try:
            with self._lock:
                trace_path.parent.mkdir(parents=True, exist_ok=True)
                with trace_path.open("a", encoding="utf-8") as handle:
                    handle.write(encoded)
                    handle.write("\n")
        except OSError:
            logger.warning(
                "failed to persist execution trace event",
                extra={
                    "request_id": request_id,
                    "trace_path": str(trace_path),
                    "event": event,
                },
            )
            return None

        return record

    def load_events(self, request_id: str) -> list[dict[str, Any]]:
        trace_path = self.trace_path(request_id)
        if not trace_path.is_file():
            return []

        events: list[dict[str, Any]] = []
        try:
            with trace_path.open("r", encoding="utf-8") as handle:
                for line in handle:
                    payload = line.strip()
                    if not payload:
                        continue
                    try:
                        parsed = json.loads(payload)
                    except json.JSONDecodeError:
                        continue
                    if isinstance(parsed, dict):
                        events.append(parsed)
        except OSError:
            logger.warning(
                "failed to read execution trace",
                extra={
                    "request_id": request_id,
                    "trace_path": str(trace_path),
                },
            )
            return []

        return events


class ExecutionTraceCallbackHandler(BaseCallbackHandler):
    def __init__(self, manager: ExecutionTraceArtifactManager, *, request_id: str) -> None:
        super().__init__()
        self._manager = manager
        self._request_id = request_id

    def _append(self, event: str, data: Mapping[str, Any], *, source: str) -> None:
        self._manager.append_event(
            request_id=self._request_id,
            event=event,
            source=source,
            data=data,
        )

    def on_llm_start(
        self,
        serialized: dict[str, Any],
        prompts: list[str],
        *,
        run_id: Any,
        parent_run_id: Any = None,
        tags: list[str] | None = None,
        metadata: Mapping[str, Any] | None = None,
        **kwargs: Any,
    ) -> None:
        self._append(
            "llm_started",
            {
                "run_id": str(run_id),
                "parent_run_id": str(parent_run_id) if parent_run_id is not None else None,
                "component": _serialized_name(serialized),
                "prompt_count": len(prompts),
                "prompt_preview": _truncate_text(prompts[0]) if prompts else None,
                "tags": tags or [],
                "metadata": metadata or {},
            },
            source="langchain.llm",
        )

    def on_chat_model_start(
        self,
        serialized: dict[str, Any],
        messages: list[list[Any]],
        *,
        run_id: Any,
        parent_run_id: Any = None,
        tags: list[str] | None = None,
        metadata: Mapping[str, Any] | None = None,
        **kwargs: Any,
    ) -> None:
        self._append(
            "chat_model_started",
            {
                "run_id": str(run_id),
                "parent_run_id": str(parent_run_id) if parent_run_id is not None else None,
                "component": _serialized_name(serialized),
                "message_count": sum(len(batch) for batch in messages),
                "messages_preview": _message_preview(messages),
                "tags": tags or [],
                "metadata": metadata or {},
            },
            source="langchain.llm",
        )

    def on_llm_end(
        self,
        response: LLMResult,
        *,
        run_id: Any,
        parent_run_id: Any = None,
        tags: list[str] | None = None,
        **kwargs: Any,
    ) -> None:
        preview, usage_metadata = _generation_preview(response)
        self._append(
            "llm_completed",
            {
                "run_id": str(run_id),
                "parent_run_id": str(parent_run_id) if parent_run_id is not None else None,
                "generation_batches": len(getattr(response, "generations", []) or []),
                "output_preview": preview,
                "usage": usage_metadata,
                "tags": tags or [],
            },
            source="langchain.llm",
        )

    def on_tool_start(
        self,
        serialized: dict[str, Any],
        input_str: str,
        *,
        run_id: Any,
        parent_run_id: Any = None,
        tags: list[str] | None = None,
        metadata: Mapping[str, Any] | None = None,
        inputs: Mapping[str, Any] | None = None,
        **kwargs: Any,
    ) -> None:
        self._append(
            "tool_started",
            {
                "run_id": str(run_id),
                "parent_run_id": str(parent_run_id) if parent_run_id is not None else None,
                "tool_name": _serialized_name(serialized),
                "input_preview": _truncate_text(input_str),
                "inputs": inputs or {},
                "tags": tags or [],
                "metadata": metadata or {},
            },
            source="langchain.tool",
        )

    def on_tool_end(
        self,
        output: Any,
        *,
        run_id: Any,
        parent_run_id: Any = None,
        **kwargs: Any,
    ) -> None:
        self._append(
            "tool_completed",
            {
                "run_id": str(run_id),
                "parent_run_id": str(parent_run_id) if parent_run_id is not None else None,
                "output_type": type(output).__name__,
                "output_preview": _stringify_content(output),
            },
            source="langchain.tool",
        )

    def on_tool_error(
        self,
        error: BaseException,
        *,
        run_id: Any,
        parent_run_id: Any = None,
        **kwargs: Any,
    ) -> None:
        self._append(
            "tool_failed",
            {
                "run_id": str(run_id),
                "parent_run_id": str(parent_run_id) if parent_run_id is not None else None,
                "error_type": error.__class__.__name__,
                "message": _truncate_text(str(error)),
            },
            source="langchain.tool",
        )