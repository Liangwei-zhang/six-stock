from __future__ import annotations

import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient

from apps.public_api.routers import integration_status
from infra.core.errors import register_exception_handlers


class _FakeIntegrationStatusService:
    async def snapshot(self) -> dict:
        return {
            "generated_at": "2026-04-15T12:00:00+00:00",
            "projects": [
                {
                    "key": "stock_py",
                    "label": "stock-py",
                    "role": "控制平面主脑",
                    "mode": "online",
                    "status": "healthy",
                    "configured": True,
                    "detail": "scanner ready",
                    "endpoint": None,
                    "updated_at": "2026-04-15T12:00:00+00:00",
                    "meta": {"public_api_port": 8012},
                },
                {
                    "key": "vnpy",
                    "label": "vnpy",
                    "role": "因子工厂 + 执行平面",
                    "mode": "hybrid",
                    "status": "paper",
                    "configured": True,
                    "detail": "alpha snapshot healthy · execution paper",
                    "endpoint": None,
                    "updated_at": "2026-04-15T12:00:00+00:00",
                    "meta": {"alpha_factory_status": "healthy", "execution_bridge_status": "paper"},
                },
            ],
        }


class IntegrationStatusRouterIntegrationTest(unittest.TestCase):
    def setUp(self) -> None:
        self.app = FastAPI()
        register_exception_handlers(self.app)
        self.app.include_router(integration_status.router, prefix="/v1")
        self.app.dependency_overrides[integration_status._service] = _FakeIntegrationStatusService
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        self.client.close()
        self.app.dependency_overrides.clear()

    def test_returns_project_status_snapshot(self) -> None:
        response = self.client.get("/v1/integrations/status")
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["generated_at"], "2026-04-15T12:00:00+00:00")
        self.assertEqual(payload["projects"][0]["key"], "stock_py")
        self.assertEqual(payload["projects"][1]["status"], "paper")


if __name__ == "__main__":
    unittest.main()
