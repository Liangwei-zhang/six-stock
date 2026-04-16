"""Utilities for normalizing LLM provider names."""

from __future__ import annotations


PROVIDER_ALIASES = {
    "minmax": "minimax",
}


def normalize_provider_name(provider: str) -> str:
    """Return the canonical provider name for config and runtime usage."""
    normalized = provider.strip().lower()
    return PROVIDER_ALIASES.get(normalized, normalized)