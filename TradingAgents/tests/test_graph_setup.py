import unittest
from unittest.mock import patch

from tradingagents.graph.conditional_logic import ConditionalLogic
from tradingagents.graph.setup import GraphSetup


class _FakeStateGraph:
    def __init__(self, _state_type):
        self.conditional_edges = []

    def add_node(self, *_args, **_kwargs):
        return None

    def add_edge(self, *_args, **_kwargs):
        return None

    def add_conditional_edges(self, source, condition, path_map):
        self.conditional_edges.append(
            {
                "source": source,
                "condition": condition,
                "path_map": path_map,
            }
        )

    def compile(self):
        return self


class GraphSetupTests(unittest.TestCase):
    @patch("tradingagents.graph.setup.StateGraph", _FakeStateGraph)
    @patch("tradingagents.graph.setup.create_portfolio_manager", return_value=object())
    @patch("tradingagents.graph.setup.create_conservative_debator", return_value=object())
    @patch("tradingagents.graph.setup.create_neutral_debator", return_value=object())
    @patch("tradingagents.graph.setup.create_aggressive_debator", return_value=object())
    @patch("tradingagents.graph.setup.create_trader", return_value=object())
    @patch("tradingagents.graph.setup.create_research_manager", return_value=object())
    @patch("tradingagents.graph.setup.create_bear_researcher", return_value=object())
    @patch("tradingagents.graph.setup.create_bull_researcher", return_value=object())
    @patch("tradingagents.graph.setup.create_msg_delete", return_value=object())
    @patch("tradingagents.graph.setup.agent_exports.create_fundamentals_analyst", return_value=object())
    @patch("tradingagents.graph.setup.agent_exports.create_news_analyst", return_value=object())
    @patch("tradingagents.graph.setup.agent_exports.create_social_media_analyst", return_value=object())
    @patch("tradingagents.graph.setup.agent_exports.create_market_analyst", return_value=object())
    def test_setup_graph_maps_short_clear_tokens_to_actual_nodes(self, *_mocks):
        graph_setup = GraphSetup(
            quick_thinking_llm=object(),
            deep_thinking_llm=object(),
            tool_nodes={
                "market": object(),
                "social": object(),
                "news": object(),
                "fundamentals": object(),
            },
            bull_memory=None,
            bear_memory=None,
            trader_memory=None,
            invest_judge_memory=None,
            portfolio_manager_memory=None,
            conditional_logic=ConditionalLogic(),
        )

        graph = graph_setup.setup_graph(["market"])

        market_edges = next(
            item for item in graph.conditional_edges if item["source"] == "Market Analyst"
        )
        self.assertEqual(
            market_edges["path_map"],
            {
                "tools_market": "tools_market",
                "Msg Clear Market": "Msg Clear Market Analyst",
            },
        )


if __name__ == "__main__":
    unittest.main()
