_LAZY_EXPORTS = {
    "create_msg_delete": (
        "tradingagents.agents.utils.agent_utils",
        "create_msg_delete",
    ),
    "AgentState": (
        "tradingagents.agents.utils.agent_states",
        "AgentState",
    ),
    "InvestDebateState": (
        "tradingagents.agents.utils.agent_states",
        "InvestDebateState",
    ),
    "RiskDebateState": (
        "tradingagents.agents.utils.agent_states",
        "RiskDebateState",
    ),
    "FinancialSituationMemory": (
        "tradingagents.agents.utils.memory",
        "FinancialSituationMemory",
    ),
    "create_fundamentals_analyst": (
        "tradingagents.agents.analysts.fundamentals_analyst",
        "create_fundamentals_analyst",
    ),
    "create_market_analyst": (
        "tradingagents.agents.analysts.market_analyst",
        "create_market_analyst",
    ),
    "create_news_analyst": (
        "tradingagents.agents.analysts.news_analyst",
        "create_news_analyst",
    ),
    "create_social_media_analyst": (
        "tradingagents.agents.analysts.social_media_analyst",
        "create_social_media_analyst",
    ),
    "create_bear_researcher": (
        "tradingagents.agents.researchers.bear_researcher",
        "create_bear_researcher",
    ),
    "create_bull_researcher": (
        "tradingagents.agents.researchers.bull_researcher",
        "create_bull_researcher",
    ),
    "create_aggressive_debator": (
        "tradingagents.agents.risk_mgmt.aggressive_debator",
        "create_aggressive_debator",
    ),
    "create_conservative_debator": (
        "tradingagents.agents.risk_mgmt.conservative_debator",
        "create_conservative_debator",
    ),
    "create_neutral_debator": (
        "tradingagents.agents.risk_mgmt.neutral_debator",
        "create_neutral_debator",
    ),
    "create_research_manager": (
        "tradingagents.agents.managers.research_manager",
        "create_research_manager",
    ),
    "create_portfolio_manager": (
        "tradingagents.agents.managers.portfolio_manager",
        "create_portfolio_manager",
    ),
    "create_trader": (
        "tradingagents.agents.trader.trader",
        "create_trader",
    ),
}


def __getattr__(name: str):
    if name in _LAZY_EXPORTS:
        from importlib import import_module

        module_name, attr_name = _LAZY_EXPORTS[name]
        module = import_module(module_name)
        value = getattr(module, attr_name)
        globals()[name] = value
        return value
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

__all__ = [
    "FinancialSituationMemory",
    "AgentState",
    "create_msg_delete",
    "InvestDebateState",
    "RiskDebateState",
    "create_bear_researcher",
    "create_bull_researcher",
    "create_research_manager",
    "create_fundamentals_analyst",
    "create_market_analyst",
    "create_neutral_debator",
    "create_news_analyst",
    "create_aggressive_debator",
    "create_portfolio_manager",
    "create_conservative_debator",
    "create_social_media_analyst",
    "create_trader",
]
