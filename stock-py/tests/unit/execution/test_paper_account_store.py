from __future__ import annotations

import tempfile
import unittest

from domains.execution.paper_account_store import PaperAccountStore


class PaperAccountStoreTest(unittest.IsolatedAsyncioTestCase):
    async def test_execute_buy_and_sell_updates_cash_positions_and_realized_pnl(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            store = PaperAccountStore(root=temp_dir, initial_cash=1000.0)

            buy_fill = await store.execute_order(
                symbol="AAPL",
                side="buy",
                price=100.0,
                quantity=5,
                external_ref="signal:1",
                metadata={"signal_score": 82.0, "signal_source": "signal.generated"},
            )
            self.assertEqual(buy_fill["status"], "executed")
            account_after_buy = await store.get_account_summary()
            self.assertEqual(account_after_buy["cash"], 500.0)
            self.assertEqual(account_after_buy["positions"][0]["quantity"], 5.0)

            sell_fill = await store.execute_order(
                symbol="AAPL",
                side="sell",
                price=110.0,
                quantity=5,
                external_ref="signal:2",
            )
            self.assertEqual(sell_fill["status"], "executed")
            self.assertEqual(sell_fill["realized_pnl"], 50.0)
            self.assertEqual(sell_fill["metadata"]["entry_score"], 82.0)

            account_after_sell = await store.get_account_summary()
            self.assertEqual(account_after_sell["cash"], 1050.0)
            self.assertEqual(account_after_sell["realized_pnl"], 50.0)
            self.assertEqual(account_after_sell["positions"], [])

    async def test_execute_order_is_idempotent_on_external_ref(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            store = PaperAccountStore(root=temp_dir, initial_cash=1000.0)

            first = await store.execute_order(
                symbol="MSFT",
                side="buy",
                price=100.0,
                quantity=2,
                external_ref="signal:42",
            )
            second = await store.execute_order(
                symbol="MSFT",
                side="buy",
                price=100.0,
                quantity=2,
                external_ref="signal:42",
            )

            self.assertEqual(first["execution_id"], second["execution_id"])
            fills = await store.list_fills(limit=10)
            self.assertEqual(len(fills), 1)


if __name__ == "__main__":
    unittest.main()
