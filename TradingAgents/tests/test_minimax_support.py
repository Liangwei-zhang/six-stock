import unittest
from unittest.mock import patch

from tradingagents.llm_clients.factory import create_llm_client
from tradingagents.llm_clients.openai_client import OpenAIClient
from tradingagents.llm_clients.validators import validate_model
from tradingagents.service.schemas import AnalysisConfigOverrides


class MiniMaxSupportTests(unittest.TestCase):
    @patch.dict("os.environ", {"MINIMAX_API_KEY": "minimax-key-123"}, clear=False)
    @patch("tradingagents.llm_clients.openai_client.NormalizedChatOpenAI")
    def test_minimax_uses_default_endpoint_and_env_key(self, mock_chat):
        client = OpenAIClient("MiniMax-M2.7", provider="minimax")

        client.get_llm()

        call_kwargs = mock_chat.call_args[1]
        self.assertEqual(call_kwargs.get("base_url"), "https://api.minimax.io/v1")
        self.assertEqual(call_kwargs.get("api_key"), "minimax-key-123")
        self.assertNotIn("use_responses_api", call_kwargs)

    def test_factory_and_service_schema_normalize_minmax_alias(self):
        overrides = AnalysisConfigOverrides(llm_provider="MinMax")
        client = create_llm_client("minmax", "MiniMax-M2.7")

        self.assertEqual(overrides.llm_provider, "minimax")
        self.assertIsInstance(client, OpenAIClient)
        self.assertEqual(client.provider, "minimax")

    def test_known_minimax_models_validate(self):
        for model in (
            "MiniMax-M2.7",
            "MiniMax-M2.7-highspeed",
            "MiniMax-M2.5",
            "MiniMax-M2.5-highspeed",
        ):
            with self.subTest(model=model):
                self.assertTrue(validate_model("minimax", model))


if __name__ == "__main__":
    unittest.main()