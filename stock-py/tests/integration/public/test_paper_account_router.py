from __future__ import annotations

import tempfile
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient

from apps.public_api.routers import paper_account
from domains.execution.paper_account_store import PaperAccountStore
from infra.core.errors import register_exception_handlers


class PaperAccountRouterIntegrationTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.store = PaperAccountStore(root=self.temp_dir.name, initial_cash=5000.0)
        self.app = FastAPI()
        register_exception_handlers(self.app)
        self.app.include_router(paper_account.router, prefix="/v1")
        self.app.include_router(paper_account.internal_router, prefix="/v1")
        self.app.dependency_overrides[paper_account._store] = lambda: self.store
        self.app.dependency_overrides[paper_account.require_internal_sidecar_secret] = (
            lambda: None
        )
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        self.client.close()
        self.app.dependency_overrides.clear()
        self.temp_dir.cleanup()

    def test_reset_and_list_fills(self) -> None:
        response = self.client.post("/v1/internal/paper-account/reset")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["cash"], 5000.0)

        fills_response = self.client.get("/v1/paper-account/fills")
        self.assertEqual(fills_response.status_code, 200)
        self.assertEqual(fills_response.json(), [])


if __name__ == "__main__":
    unittest.main()
