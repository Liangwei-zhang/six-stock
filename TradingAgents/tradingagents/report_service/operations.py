from __future__ import annotations

from math import ceil

from .config import ServiceSettings
from .schemas import OperationalAdvisory, OperationalAlert, QueueMetrics, WorkerAutoscalingAdvice


def build_operational_advisory(
    *,
    queue_metrics: QueueMetrics,
    settings: ServiceSettings,
) -> OperationalAdvisory:
    min_workers = settings.worker_autoscaling_min_workers
    max_workers = settings.worker_autoscaling_max_workers
    target_queue_depth_per_worker = settings.worker_autoscaling_target_queue_depth_per_worker
    scale_out_ready_age_seconds = settings.worker_autoscaling_scale_out_ready_age_seconds
    scale_out_claim_latency_ms = settings.worker_autoscaling_scale_out_claim_latency_ms

    ready_depth = max(0, queue_metrics.ready_depth)
    inflight_depth = max(0, queue_metrics.inflight_depth)
    total_backlog = ready_depth + inflight_depth

    recommended_workers = max(
        min_workers,
        ceil(total_backlog / target_queue_depth_per_worker) if total_backlog > 0 else min_workers,
    )
    reason_codes: list[str] = []

    if total_backlog > 0:
        reason_codes.append("queue_backlog")

    if (
        ready_depth > 0
        and queue_metrics.oldest_ready_age_seconds is not None
        and queue_metrics.oldest_ready_age_seconds >= scale_out_ready_age_seconds
    ):
        recommended_workers += 1
        reason_codes.append("oldest_ready_age_high")

    claim_latency_p95 = queue_metrics.claim_latency_ms.p95_ms
    if (
        ready_depth > 0
        and claim_latency_p95 is not None
        and claim_latency_p95 >= scale_out_claim_latency_ms
    ):
        recommended_workers += 1
        reason_codes.append("claim_latency_high")

    if queue_metrics.dead_letter_depth > 0:
        reason_codes.append("dead_letter_present")

    recommended_workers = min(max_workers, max(min_workers, recommended_workers))

    alerts: list[OperationalAlert] = []

    if (
        queue_metrics.oldest_ready_age_seconds is not None
        and queue_metrics.oldest_ready_age_seconds >= settings.worker_alert_ready_age_seconds
    ):
        alerts.append(
            OperationalAlert(
                code="queue_oldest_ready_age_high",
                severity="warning",
                message="oldest queued job age exceeded the configured alert threshold",
                current_value=queue_metrics.oldest_ready_age_seconds,
                threshold=float(settings.worker_alert_ready_age_seconds),
            )
        )

    if claim_latency_p95 is not None and claim_latency_p95 >= settings.worker_alert_claim_latency_ms:
        alerts.append(
            OperationalAlert(
                code="queue_claim_latency_high",
                severity="warning",
                message="queue claim latency p95 exceeded the configured alert threshold",
                current_value=float(claim_latency_p95),
                threshold=float(settings.worker_alert_claim_latency_ms),
            )
        )

    if queue_metrics.dead_letter_depth >= settings.worker_alert_dead_letter_depth:
        alerts.append(
            OperationalAlert(
                code="dead_letter_depth_high",
                severity="critical",
                message="dead-letter queue depth exceeded the configured alert threshold",
                current_value=float(queue_metrics.dead_letter_depth),
                threshold=float(settings.worker_alert_dead_letter_depth),
            )
        )

    if (
        recommended_workers >= max_workers
        and ready_depth > target_queue_depth_per_worker * max_workers
    ):
        alerts.append(
            OperationalAlert(
                code="worker_capacity_saturated",
                severity="critical",
                message="recommended worker count is already at the configured maximum while backlog remains above target",
                current_value=float(ready_depth),
                threshold=float(target_queue_depth_per_worker * max_workers),
            )
        )

    return OperationalAdvisory(
        worker_autoscaling=WorkerAutoscalingAdvice(
            min_workers=min_workers,
            max_workers=max_workers,
            target_queue_depth_per_worker=target_queue_depth_per_worker,
            scale_out_ready_age_seconds=scale_out_ready_age_seconds,
            scale_out_claim_latency_ms=scale_out_claim_latency_ms,
            recommended_workers=recommended_workers,
            reason_codes=reason_codes,
        ),
        alerts=alerts,
    )