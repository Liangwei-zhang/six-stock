from __future__ import annotations

from dataclasses import dataclass

from .schemas import ErrorResponse, JobError


@dataclass
class ServiceError(Exception):
    status_code: int
    code: str
    message: str
    request_id: str | None = None
    retryable: bool = False

    def __str__(self) -> str:
        return self.message

    def to_error_response(self) -> ErrorResponse:
        return ErrorResponse(
            request_id=self.request_id,
            status="failed",
            code=self.code,
            message=self.message,
            retryable=self.retryable,
        )

    def to_job_error(self) -> JobError:
        return JobError(
            code=self.code,
            message=self.message,
            retryable=self.retryable,
        )


def to_service_error(exc: Exception, request_id: str | None = None) -> ServiceError:
    if isinstance(exc, ServiceError):
        if request_id and exc.request_id is None:
            exc.request_id = request_id
        return exc

    status_code = getattr(exc, "status_code", None)
    detail = getattr(exc, "detail", None)
    if isinstance(status_code, int):
        if isinstance(detail, dict):
            return ServiceError(
                status_code=status_code,
                code=str(detail.get("code") or detail.get("status") or f"http_{status_code}"),
                message=str(detail.get("message") or detail),
                request_id=detail.get("request_id") or request_id,
                retryable=status_code >= 500,
            )
        return ServiceError(
            status_code=status_code,
            code=f"http_{status_code}",
            message=str(detail or exc),
            request_id=request_id,
            retryable=status_code >= 500,
        )

    if isinstance(exc, ModuleNotFoundError):
        return ServiceError(
            status_code=503,
            code="dependency_missing",
            message=str(exc),
            request_id=request_id,
            retryable=False,
        )

    if isinstance(exc, TimeoutError):
        return ServiceError(
            status_code=504,
            code="analysis_timeout",
            message=str(exc),
            request_id=request_id,
            retryable=True,
        )

    if isinstance(exc, (ConnectionError, OSError)):
        return ServiceError(
            status_code=502,
            code="provider_unavailable",
            message=str(exc),
            request_id=request_id,
            retryable=True,
        )

    if isinstance(exc, ValueError):
        return ServiceError(
            status_code=400,
            code="invalid_request",
            message=str(exc),
            request_id=request_id,
            retryable=False,
        )

    return ServiceError(
        status_code=500,
        code="internal_error",
        message=str(exc),
        request_id=request_id,
        retryable=True,
    )