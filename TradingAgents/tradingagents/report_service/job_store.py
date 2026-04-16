from __future__ import annotations

import json
import sqlite3
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol


@dataclass(frozen=True)
class StoredJob:
    job_id: str
    request_id: str
    status: str
    created_at: str
    started_at: str | None
    finished_at: str | None
    duration_ms: int | None
    attempt_count: int
    request_payload: dict[str, Any]
    result_payload: dict[str, Any] | None
    error_payload: dict[str, Any] | None
    cancel_requested: bool = False


class DuplicateRequestIdError(Exception):
    def __init__(self, request_id: str) -> None:
        super().__init__(f"duplicate request_id: {request_id}")
        self.request_id = request_id


class JobStore(Protocol):
    @property
    def path(self) -> str: ...

    def save_job(
        self,
        *,
        job_id: str,
        request_id: str,
        status: str,
        created_at: str,
        started_at: str | None,
        finished_at: str | None,
        duration_ms: int | None,
        attempt_count: int,
        request_payload: dict[str, Any],
        result_payload: dict[str, Any] | None,
        error_payload: dict[str, Any] | None,
        cancel_requested: bool = False,
    ) -> None: ...

    def create_job(
        self,
        *,
        job_id: str,
        request_id: str,
        created_at: str,
        request_payload: dict[str, Any],
    ) -> StoredJob: ...

    def load_jobs(self) -> list[StoredJob]: ...

    def get_job(self, job_id: str) -> StoredJob | None: ...

    def get_job_by_request_id(self, request_id: str) -> StoredJob | None: ...

    def claim_next_queued_job(self, started_at: str) -> StoredJob | None: ...

    def start_job(self, job_id: str, started_at: str) -> StoredJob | None: ...

    def start_retry(self, job_id: str, started_at: str) -> StoredJob | None: ...

    def requeue_job(self, job_id: str) -> StoredJob | None: ...

    def requeue_failed_job(self, job_id: str) -> StoredJob | None: ...

    def dead_letter_job(
        self,
        *,
        job_id: str,
        finished_at: str,
        duration_ms: int,
        error_payload: dict[str, Any],
    ) -> StoredJob | None: ...

    def cancel_job(
        self,
        *,
        job_id: str,
        finished_at: str,
        duration_ms: int,
        allow_running: bool,
    ) -> StoredJob | None: ...

    def complete_job_succeeded(
        self,
        *,
        job_id: str,
        finished_at: str,
        duration_ms: int,
        result_payload: dict[str, Any],
    ) -> StoredJob | None: ...

    def complete_job_failed(
        self,
        *,
        job_id: str,
        finished_at: str,
        duration_ms: int,
        error_payload: dict[str, Any],
    ) -> StoredJob | None: ...

    def delete_jobs(self, job_ids: list[str]) -> int: ...

    def mark_incomplete_jobs_interrupted(
        self,
        finished_at: str,
        statuses: tuple[str, ...] = ("queued", "running"),
    ) -> int: ...


class SQLiteJobStore:
    def __init__(self, path: str) -> None:
        self._path = Path(path)
        self._lock = threading.Lock()
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    @property
    def path(self) -> str:
        return str(self._path)

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self._path)
        connection.row_factory = sqlite3.Row
        return connection

    def _initialize(self) -> None:
        with self._lock, self._connect() as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS jobs (
                    job_id TEXT PRIMARY KEY,
                    request_id TEXT NOT NULL UNIQUE,
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    started_at TEXT,
                    finished_at TEXT,
                    duration_ms INTEGER,
                    attempt_count INTEGER NOT NULL DEFAULT 0,
                    request_json TEXT NOT NULL,
                    result_json TEXT,
                    error_json TEXT,
                    cancel_requested INTEGER NOT NULL DEFAULT 0
                )
                """
            )
            columns = {
                row["name"]
                for row in connection.execute("PRAGMA table_info(jobs)").fetchall()
            }
            if "cancel_requested" not in columns:
                connection.execute(
                    "ALTER TABLE jobs ADD COLUMN cancel_requested INTEGER NOT NULL DEFAULT 0"
                )

    def save_job(
        self,
        *,
        job_id: str,
        request_id: str,
        status: str,
        created_at: str,
        started_at: str | None,
        finished_at: str | None,
        duration_ms: int | None,
        attempt_count: int,
        request_payload: dict[str, Any],
        result_payload: dict[str, Any] | None,
        error_payload: dict[str, Any] | None,
        cancel_requested: bool = False,
    ) -> None:
        with self._lock, self._connect() as connection:
            connection.execute(
                """
                INSERT INTO jobs (
                    job_id,
                    request_id,
                    status,
                    created_at,
                    started_at,
                    finished_at,
                    duration_ms,
                    attempt_count,
                    request_json,
                    result_json,
                    error_json,
                    cancel_requested
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(job_id) DO UPDATE SET
                    request_id=excluded.request_id,
                    status=excluded.status,
                    created_at=excluded.created_at,
                    started_at=excluded.started_at,
                    finished_at=excluded.finished_at,
                    duration_ms=excluded.duration_ms,
                    attempt_count=excluded.attempt_count,
                    request_json=excluded.request_json,
                    result_json=excluded.result_json,
                    error_json=excluded.error_json,
                    cancel_requested=excluded.cancel_requested
                """,
                (
                    job_id,
                    request_id,
                    status,
                    created_at,
                    started_at,
                    finished_at,
                    duration_ms,
                    attempt_count,
                    json.dumps(request_payload, sort_keys=True),
                    json.dumps(result_payload, sort_keys=True) if result_payload is not None else None,
                    json.dumps(error_payload, sort_keys=True) if error_payload is not None else None,
                    int(cancel_requested),
                ),
            )

    def create_job(
        self,
        *,
        job_id: str,
        request_id: str,
        created_at: str,
        request_payload: dict[str, Any],
    ) -> StoredJob:
        try:
            with self._lock, self._connect() as connection:
                connection.execute(
                    """
                    INSERT INTO jobs (
                        job_id,
                        request_id,
                        status,
                        created_at,
                        started_at,
                        finished_at,
                        duration_ms,
                        attempt_count,
                        request_json,
                        result_json,
                        error_json,
                        cancel_requested
                    ) VALUES (?, ?, 'queued', ?, NULL, NULL, NULL, 0, ?, NULL, NULL, 0)
                    """,
                    (
                        job_id,
                        request_id,
                        created_at,
                        json.dumps(request_payload, sort_keys=True),
                    ),
                )
        except sqlite3.IntegrityError as exc:
            raise DuplicateRequestIdError(request_id) from exc

        job = self.get_job(job_id)
        if job is None:
            raise KeyError(job_id)
        return job

    def load_jobs(self) -> list[StoredJob]:
        with self._lock, self._connect() as connection:
            rows = connection.execute(
                """
                SELECT
                    job_id,
                    request_id,
                    status,
                    created_at,
                    started_at,
                    finished_at,
                    duration_ms,
                    attempt_count,
                    request_json,
                    result_json,
                    error_json,
                    cancel_requested
                FROM jobs
                ORDER BY created_at ASC
                """
            ).fetchall()

        return [self._row_to_job(row) for row in rows]

    def get_job(self, job_id: str) -> StoredJob | None:
        with self._lock, self._connect() as connection:
            row = connection.execute(
                """
                SELECT
                    job_id,
                    request_id,
                    status,
                    created_at,
                    started_at,
                    finished_at,
                    duration_ms,
                    attempt_count,
                    request_json,
                    result_json,
                    error_json,
                    cancel_requested
                FROM jobs
                WHERE job_id = ?
                """,
                (job_id,),
            ).fetchone()

        if row is None:
            return None
        return self._row_to_job(row)

    def get_job_by_request_id(self, request_id: str) -> StoredJob | None:
        with self._lock, self._connect() as connection:
            row = connection.execute(
                """
                SELECT
                    job_id,
                    request_id,
                    status,
                    created_at,
                    started_at,
                    finished_at,
                    duration_ms,
                    attempt_count,
                    request_json,
                    result_json,
                    error_json,
                    cancel_requested
                FROM jobs
                WHERE request_id = ?
                """,
                (request_id,),
            ).fetchone()

        if row is None:
            return None
        return self._row_to_job(row)

    def claim_next_queued_job(self, started_at: str) -> StoredJob | None:
        with self._lock, self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                row = connection.execute(
                    """
                    SELECT job_id
                    FROM jobs
                    WHERE status = 'queued'
                    ORDER BY created_at ASC, job_id ASC
                    LIMIT 1
                    """
                ).fetchone()
                if row is None:
                    connection.commit()
                    return None

                job_id = str(row["job_id"])
                cursor = connection.execute(
                    """
                    UPDATE jobs
                    SET
                        status = 'running',
                        started_at = ?,
                        finished_at = NULL,
                        duration_ms = NULL,
                        attempt_count = attempt_count + 1,
                        error_json = NULL,
                        cancel_requested = 0
                    WHERE job_id = ? AND status = 'queued'
                    """,
                    (started_at, job_id),
                )
                if int(cursor.rowcount or 0) != 1:
                    connection.rollback()
                    return None

                claimed = connection.execute(
                    """
                    SELECT
                        job_id,
                        request_id,
                        status,
                        created_at,
                        started_at,
                        finished_at,
                        duration_ms,
                        attempt_count,
                        request_json,
                        result_json,
                        error_json,
                        cancel_requested
                    FROM jobs
                    WHERE job_id = ?
                    """,
                    (job_id,),
                ).fetchone()
                connection.commit()
            except Exception:
                connection.rollback()
                raise

        if claimed is None:
            return None
        return self._row_to_job(claimed)

    def start_job(self, job_id: str, started_at: str) -> StoredJob | None:
        with self._lock, self._connect() as connection:
            connection.execute(
                """
                UPDATE jobs
                SET
                    status = 'running',
                    started_at = ?,
                    finished_at = NULL,
                    duration_ms = NULL,
                    attempt_count = attempt_count + 1,
                    error_json = NULL,
                    cancel_requested = 0
                WHERE job_id = ? AND status = 'queued'
                """,
                (started_at, job_id),
            )

        return self.get_job(job_id)

    def start_retry(self, job_id: str, started_at: str) -> StoredJob | None:
        with self._lock, self._connect() as connection:
            connection.execute(
                """
                UPDATE jobs
                SET
                    status = 'running',
                    started_at = ?,
                    finished_at = NULL,
                    duration_ms = NULL,
                    attempt_count = attempt_count + 1,
                    error_json = NULL,
                    cancel_requested = 0
                WHERE job_id = ? AND status = 'running'
                """,
                (started_at, job_id),
            )

        return self.get_job(job_id)

    def requeue_job(self, job_id: str) -> StoredJob | None:
        with self._lock, self._connect() as connection:
            connection.execute(
                """
                UPDATE jobs
                SET
                    status = 'queued',
                    started_at = NULL,
                    finished_at = NULL,
                    duration_ms = NULL,
                    result_json = NULL,
                    error_json = NULL,
                    cancel_requested = 0
                WHERE job_id = ? AND status IN ('queued', 'running')
                """,
                (job_id,),
            )

        return self.get_job(job_id)

    def requeue_failed_job(self, job_id: str) -> StoredJob | None:
        with self._lock, self._connect() as connection:
            connection.execute(
                """
                UPDATE jobs
                SET
                    status = 'queued',
                    started_at = NULL,
                    finished_at = NULL,
                    duration_ms = NULL,
                    result_json = NULL,
                    error_json = NULL,
                    cancel_requested = 0
                WHERE job_id = ? AND status = 'failed'
                """,
                (job_id,),
            )

        return self.get_job(job_id)

    def dead_letter_job(
        self,
        *,
        job_id: str,
        finished_at: str,
        duration_ms: int,
        error_payload: dict[str, Any],
    ) -> StoredJob | None:
        with self._lock, self._connect() as connection:
            connection.execute(
                """
                UPDATE jobs
                SET
                    status = 'failed',
                    finished_at = ?,
                    duration_ms = ?,
                    result_json = NULL,
                    error_json = ?,
                    cancel_requested = 0
                WHERE job_id = ? AND status IN ('queued', 'running')
                """,
                (
                    finished_at,
                    duration_ms,
                    json.dumps(error_payload, sort_keys=True),
                    job_id,
                ),
            )

        return self.get_job(job_id)

    def cancel_job(
        self,
        *,
        job_id: str,
        finished_at: str,
        duration_ms: int,
        allow_running: bool,
    ) -> StoredJob | None:
        current = self.get_job(job_id)
        if current is None:
            return None

        if current.status == "canceled":
            return current

        allowed_statuses = ["queued"]
        if allow_running:
            allowed_statuses.append("running")
        if current.status not in allowed_statuses:
            return current

        error_payload = json.dumps(
            {
                "code": "job_canceled",
                "message": (
                    "job was canceled during execution"
                    if current.status == "running"
                    else "job was canceled before execution"
                ),
                "retryable": True,
            },
            sort_keys=True,
        )

        placeholders = ", ".join("?" for _ in allowed_statuses)
        with self._lock, self._connect() as connection:
            connection.execute(
                f"""
                UPDATE jobs
                SET
                    status = 'canceled',
                    finished_at = ?,
                    duration_ms = ?,
                    error_json = ?,
                    cancel_requested = 1
                WHERE job_id = ? AND status IN ({placeholders})
                """,
                (finished_at, duration_ms, error_payload, job_id, *allowed_statuses),
            )

        return self.get_job(job_id)

    def complete_job_succeeded(
        self,
        *,
        job_id: str,
        finished_at: str,
        duration_ms: int,
        result_payload: dict[str, Any],
    ) -> StoredJob | None:
        with self._lock, self._connect() as connection:
            connection.execute(
                """
                UPDATE jobs
                SET
                    status = 'succeeded',
                    finished_at = ?,
                    duration_ms = ?,
                    result_json = ?,
                    error_json = NULL,
                    cancel_requested = 0
                WHERE job_id = ? AND status = 'running'
                """,
                (
                    finished_at,
                    duration_ms,
                    json.dumps(result_payload, sort_keys=True),
                    job_id,
                ),
            )

        return self.get_job(job_id)

    def complete_job_failed(
        self,
        *,
        job_id: str,
        finished_at: str,
        duration_ms: int,
        error_payload: dict[str, Any],
    ) -> StoredJob | None:
        with self._lock, self._connect() as connection:
            connection.execute(
                """
                UPDATE jobs
                SET
                    status = 'failed',
                    finished_at = ?,
                    duration_ms = ?,
                    error_json = ?,
                    cancel_requested = 0
                WHERE job_id = ? AND status = 'running'
                """,
                (
                    finished_at,
                    duration_ms,
                    json.dumps(error_payload, sort_keys=True),
                    job_id,
                ),
            )

        return self.get_job(job_id)

    def delete_jobs(self, job_ids: list[str]) -> int:
        if not job_ids:
            return 0

        placeholders = ", ".join("?" for _ in job_ids)
        with self._lock, self._connect() as connection:
            cursor = connection.execute(
                f"DELETE FROM jobs WHERE job_id IN ({placeholders})",
                tuple(job_ids),
            )
            return int(cursor.rowcount or 0)

    def mark_incomplete_jobs_interrupted(
        self,
        finished_at: str,
        statuses: tuple[str, ...] = ("queued", "running"),
    ) -> int:
        if not statuses:
            return 0

        error_payload = json.dumps(
            {
                "code": "job_interrupted",
                "message": "job was interrupted by service restart",
                "retryable": True,
            },
            sort_keys=True,
        )

        placeholders = ", ".join("?" for _ in statuses)
        with self._lock, self._connect() as connection:
            cursor = connection.execute(
                f"""
                UPDATE jobs
                SET
                    status = 'failed',
                    finished_at = ?,
                    duration_ms = COALESCE(duration_ms, 0),
                    error_json = ?,
                    cancel_requested = 0
                WHERE status IN ({placeholders})
                """,
                (finished_at, error_payload, *statuses),
            )
            return int(cursor.rowcount or 0)

    def _row_to_job(self, row: sqlite3.Row) -> StoredJob:
        return StoredJob(
            job_id=str(row["job_id"]),
            request_id=str(row["request_id"]),
            status=str(row["status"]),
            created_at=str(row["created_at"]),
            started_at=row["started_at"],
            finished_at=row["finished_at"],
            duration_ms=row["duration_ms"],
            attempt_count=int(row["attempt_count"]),
            request_payload=json.loads(row["request_json"]),
            result_payload=json.loads(row["result_json"]) if row["result_json"] else None,
            error_payload=json.loads(row["error_json"]) if row["error_json"] else None,
            cancel_requested=bool(row["cancel_requested"]),
        )