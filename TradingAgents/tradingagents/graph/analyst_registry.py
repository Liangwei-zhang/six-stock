from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable


@dataclass(frozen=True)
class AnalystDefinition:
    name: str
    label: str
    description: str
    report_field: str
    factory_name: str
    tool_key: str


_ANALYST_DEFINITIONS = (
    AnalystDefinition(
        name="market",
        label="Market Analyst",
        description="Technical market structure and price action analysis.",
        report_field="market",
        factory_name="create_market_analyst",
        tool_key="market",
    ),
    AnalystDefinition(
        name="social",
        label="Social Media Analyst",
        description="Social sentiment and crowd positioning analysis.",
        report_field="sentiment",
        factory_name="create_social_media_analyst",
        tool_key="social",
    ),
    AnalystDefinition(
        name="news",
        label="News Analyst",
        description="Company, sector, and macro news flow analysis.",
        report_field="news",
        factory_name="create_news_analyst",
        tool_key="news",
    ),
    AnalystDefinition(
        name="fundamentals",
        label="Fundamentals Analyst",
        description="Financial statement and business quality analysis.",
        report_field="fundamentals",
        factory_name="create_fundamentals_analyst",
        tool_key="fundamentals",
    ),
)

ANALYST_REGISTRY = {
    definition.name: definition for definition in _ANALYST_DEFINITIONS
}


def list_analyst_definitions() -> tuple[AnalystDefinition, ...]:
    return _ANALYST_DEFINITIONS


def default_selected_analysts() -> list[str]:
    return [definition.name for definition in _ANALYST_DEFINITIONS]


def supported_analyst_names() -> tuple[str, ...]:
    return tuple(ANALYST_REGISTRY)


def normalize_analyst_name(value: str) -> str:
    candidate = str(value).strip().lower()
    if not candidate:
        raise ValueError("analyst name must not be empty")
    return candidate


def get_analyst_definition(name: str) -> AnalystDefinition:
    normalized_name = normalize_analyst_name(name)
    try:
        return ANALYST_REGISTRY[normalized_name]
    except KeyError as exc:
        supported = ", ".join(supported_analyst_names())
        raise ValueError(
            f"unsupported analyst '{normalized_name}'. Expected one of: {supported}"
        ) from exc


def normalize_selected_analysts(selected_analysts: Iterable[str]) -> list[str]:
    normalized: list[str] = []
    unknown: list[str] = []

    for analyst in selected_analysts:
        candidate = normalize_analyst_name(analyst)
        if candidate not in ANALYST_REGISTRY:
            unknown.append(candidate)
            continue
        if candidate not in normalized:
            normalized.append(candidate)

    if unknown:
        supported = ", ".join(supported_analyst_names())
        raise ValueError(
            f"unsupported analyst(s): {', '.join(sorted(set(unknown)))}. Expected one of: {supported}"
        )

    if not normalized:
        raise ValueError("at least one analyst must be selected")

    return normalized
