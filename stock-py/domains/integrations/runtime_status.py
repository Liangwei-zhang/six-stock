from __future__ import annotations

import time
from datetime import datetime, timezone
from typing import Any

from domains.incubation.strategy_proposal_store import StrategyProposalStore
from domains.signals.factor_snapshot_store import FactorSnapshotStore
from domains.tradingagents.gateway import TradingAgentsGateway
from infra.core.config import Settings, get_settings
from infra.http.http_client import HttpClientFactory, get_http_client_factory


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class IntegrationStatusService:
    def __init__(
        self,
        *,
        settings: Settings | None = None,
        factor_store: FactorSnapshotStore | None = None,
        proposal_store: StrategyProposalStore | None = None,
        http_client_factory: HttpClientFactory | None = None,
    ) -> None:
        self.settings = settings or get_settings()
        self.factor_store = factor_store or FactorSnapshotStore()
        self.proposal_store = proposal_store or StrategyProposalStore()
        self.http_client_factory = http_client_factory or get_http_client_factory()

    async def snapshot(self) -> dict[str, Any]:
        generated_at = utcnow().isoformat()
        projects = [
            self._stock_py_status(generated_at),
            await self._kronos_status(generated_at),
            await self._fingpt_status(generated_at),
            await self._tradingagents_status(generated_at),
            await self._vnpy_status(generated_at),
            await self._vibe_trading_status(generated_at),
        ]
        return {
            "generated_at": generated_at,
            "projects": projects,
        }

    def _stock_py_status(self, generated_at: str) -> dict[str, Any]:
        return {
            "key": "stock_py",
            "label": "stock-py",
            "role": "控制平面主脑",
            "mode": "online",
            "status": "healthy",
            "configured": True,
            "detail": "scanner / MetaGate / alerts / paper execution ready",
            "endpoint": None,
            "updated_at": generated_at,
            "meta": {
                "public_api_port": self.settings.public_api_port,
                "admin_api_port": self.settings.admin_api_port,
                "scanner_poll_interval_seconds": self.settings.scanner_poll_interval_seconds,
            },
        }

    async def _kronos_status(self, generated_at: str) -> dict[str, Any]:
        return await self._sidecar_status(
            key="kronos",
            label="Kronos",
            role="价格路径专家 sidecar",
            enabled=self.settings.scanner_kronos_enabled,
            base_url=self.settings.scanner_kronos_base_url,
            generated_at=generated_at,
        )

    async def _fingpt_status(self, generated_at: str) -> dict[str, Any]:
        return await self._sidecar_status(
            key="fingpt",
            label="FinGPT",
            role="文本金融专家 sidecar",
            enabled=self.settings.scanner_fingpt_enabled,
            base_url=self.settings.scanner_fingpt_base_url,
            generated_at=generated_at,
        )

    async def _tradingagents_status(self, generated_at: str) -> dict[str, Any]:
        gateway = TradingAgentsGateway()
        if not gateway.base_url:
            return self._status_item(
                key="tradingagents",
                label="TradingAgents",
                role="Escalation-only 复核与研报",
                mode="on-demand",
                status="disabled",
                configured=False,
                detail="TRADINGAGENTS_BASE_URL 未配置",
                endpoint=None,
                updated_at=generated_at,
            )
        return await self._remote_health_status(
            key="tradingagents",
            label="TradingAgents",
            role="Escalation-only 复核与研报",
            mode="on-demand",
            base_url=gateway.base_url,
            endpoint=f"{gateway.base_url.rstrip('/')}/health",
            headers=gateway.build_headers(),
            updated_at=generated_at,
        )

    async def _vnpy_status(self, generated_at: str) -> dict[str, Any]:
        latest_snapshot = None
        latest_proof = "尚未收到 vnpy.alpha factor snapshot"
        alpha_status = "idle"
        try:
            latest_items = await self.factor_store.list_latest_snapshots(limit=1)
            latest_snapshot = latest_items[0] if latest_items else None
        except Exception as exc:
            alpha_status = "degraded"
            latest_proof = f"factor snapshot 读取失败: {type(exc).__name__}: {exc}"
        else:
            if latest_snapshot is not None:
                alpha_status = "healthy"
                latest_proof = (
                    f"alpha snapshot {latest_snapshot.get('symbol')} @ "
                    f"{latest_snapshot.get('updated_at')}"
                )

        bridge_url = str(self.settings.vnpy_bridge_base_url or "").strip().rstrip("/")
        if bridge_url:
            bridge_status = await self._remote_health_status(
                key="vnpy_bridge",
                label="vnpy bridge",
                role="执行平面桥接",
                mode="online",
                base_url=bridge_url,
                endpoint=f"{bridge_url}/health",
                headers=None,
                updated_at=generated_at,
            )
            execution_status = str(bridge_status["status"])
            execution_detail = str(bridge_status["detail"])
            endpoint = bridge_status.get("endpoint")
        elif self.settings.paper_account_enabled:
            execution_status = "paper"
            execution_detail = "未配置外部 vnpy bridge，当前运行在 paper account 模式"
            endpoint = None
        else:
            execution_status = "disabled"
            execution_detail = "VNPY_BRIDGE_BASE_URL 未配置"
            endpoint = None

        if execution_status in {"healthy", "paper"} and alpha_status == "healthy":
            status = execution_status
        elif execution_status in {"healthy", "paper"} and alpha_status == "idle":
            status = "degraded"
        elif execution_status == "disabled" and alpha_status == "healthy":
            status = "degraded"
        elif execution_status == "disabled" and alpha_status == "idle":
            status = "disabled"
        else:
            status = "degraded"

        return self._status_item(
            key="vnpy",
            label="vnpy",
            role="因子工厂 + 执行平面",
            mode="hybrid",
            status=status,
            configured=bool(bridge_url or self.settings.paper_account_enabled or latest_snapshot),
            detail=f"alpha: {latest_proof} · execution: {execution_detail}",
            endpoint=endpoint,
            updated_at=generated_at,
            meta={
                "alpha_factory_status": alpha_status,
                "execution_bridge_status": execution_status,
                "latest_factor_snapshot": latest_snapshot,
            },
        )

    async def _vibe_trading_status(self, generated_at: str) -> dict[str, Any]:
        latest_proposal = None
        try:
            proposals = await self.proposal_store.list_proposals(limit=1)
            latest_proposal = proposals[0] if proposals else None
        except Exception as exc:
            return self._status_item(
                key="vibe_trading",
                label="Vibe-Trading",
                role="策略孵化工厂",
                mode="offline",
                status="degraded",
                configured=False,
                detail=f"策略提案读取失败: {type(exc).__name__}: {exc}",
                endpoint=None,
                updated_at=generated_at,
            )

        if latest_proposal is None:
            return self._status_item(
                key="vibe_trading",
                label="Vibe-Trading",
                role="策略孵化工厂",
                mode="offline",
                status="idle",
                configured=True,
                detail="尚未收到 Vibe-Trading proposal，可通过 publish-proposal 接入",
                endpoint=None,
                updated_at=generated_at,
            )

        decision = (
            latest_proposal.get("decision")
            if isinstance(latest_proposal.get("decision"), dict)
            else {}
        )
        approved = bool(decision.get("approved"))
        proposal_id = str(latest_proposal.get("proposal_id") or "unknown")
        return self._status_item(
            key="vibe_trading",
            label="Vibe-Trading",
            role="策略孵化工厂",
            mode="offline",
            status="healthy" if approved else "idle",
            configured=True,
            detail=(
                f"latest proposal {proposal_id} -> "
                f"{'promoted' if approved else 'awaiting promotion'}"
            ),
            endpoint=None,
            updated_at=generated_at,
            meta={
                "latest_proposal_id": proposal_id,
                "submitted_at": latest_proposal.get("submitted_at"),
                "approved": approved,
            },
        )

    async def _sidecar_status(
        self,
        *,
        key: str,
        label: str,
        role: str,
        enabled: bool,
        base_url: str | None,
        generated_at: str,
    ) -> dict[str, Any]:
        normalized_base_url = str(base_url or "").strip().rstrip("/")
        if not enabled:
            return self._status_item(
                key=key,
                label=label,
                role=role,
                mode="online",
                status="disabled",
                configured=False,
                detail=f"{label} sidecar 未启用",
                endpoint=normalized_base_url or None,
                updated_at=generated_at,
            )
        if not normalized_base_url:
            return self._status_item(
                key=key,
                label=label,
                role=role,
                mode="online",
                status="degraded",
                configured=False,
                detail=f"{label} sidecar 已启用但 base_url 缺失",
                endpoint=None,
                updated_at=generated_at,
            )
        return await self._remote_health_status(
            key=key,
            label=label,
            role=role,
            mode="online",
            base_url=normalized_base_url,
            endpoint=f"{normalized_base_url}/health",
            headers=self._sidecar_headers(),
            updated_at=generated_at,
        )

    async def _remote_health_status(
        self,
        *,
        key: str,
        label: str,
        role: str,
        mode: str,
        base_url: str,
        endpoint: str,
        headers: dict[str, str] | None,
        updated_at: str,
    ) -> dict[str, Any]:
        try:
            client = await self.http_client_factory.get_external_client()
            started_at = time.perf_counter()
            response = await client.get(endpoint, headers=headers)
            latency_ms = round((time.perf_counter() - started_at) * 1000, 2)
            payload = self._coerce_json_payload(response)
            status = "healthy" if response.status_code < 400 else "degraded"
            detail = (
                f"GET /health -> {response.status_code}"
                if response.status_code >= 400
                else "health endpoint reachable"
            )
            return self._status_item(
                key=key,
                label=label,
                role=role,
                mode=mode,
                status=status,
                configured=True,
                detail=detail,
                endpoint=base_url,
                updated_at=updated_at,
                meta={
                    "http_status": response.status_code,
                    "latency_ms": latency_ms,
                    "payload": payload,
                },
            )
        except Exception as exc:
            return self._status_item(
                key=key,
                label=label,
                role=role,
                mode=mode,
                status="degraded",
                configured=True,
                detail=f"{type(exc).__name__}: {exc}",
                endpoint=base_url,
                updated_at=updated_at,
            )

    def _sidecar_headers(self) -> dict[str, str]:
        headers = {"Accept": "application/json"}
        if self.settings.internal_sidecar_secret:
            headers["X-Internal-Sidecar-Secret"] = self.settings.internal_sidecar_secret
        return headers

    @staticmethod
    def _coerce_json_payload(response: Any) -> dict[str, Any] | None:
        try:
            payload = response.json()
        except Exception:
            return None
        return payload if isinstance(payload, dict) else None

    @staticmethod
    def _status_item(
        *,
        key: str,
        label: str,
        role: str,
        mode: str,
        status: str,
        configured: bool,
        detail: str,
        endpoint: str | None,
        updated_at: str,
        meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        return {
            "key": key,
            "label": label,
            "role": role,
            "mode": mode,
            "status": status,
            "configured": configured,
            "detail": detail,
            "endpoint": endpoint,
            "updated_at": updated_at,
            "meta": meta or {},
        }
