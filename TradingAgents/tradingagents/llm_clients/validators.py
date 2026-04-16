"""Model name validators for each provider."""

from .model_catalog import get_known_models
from .provider_utils import normalize_provider_name


DYNAMIC_MODEL_PROVIDERS = frozenset({"ollama", "openrouter"})


VALID_MODELS = {
    provider: models
    for provider, models in get_known_models().items()
    if provider not in DYNAMIC_MODEL_PROVIDERS
}


def validate_model(provider: str, model: str) -> bool:
    """Check if model name is valid for the given provider.

    For ollama and openrouter, any model is accepted.
    """
    provider_lower = normalize_provider_name(provider)

    if provider_lower in DYNAMIC_MODEL_PROVIDERS:
        return True

    if provider_lower not in VALID_MODELS:
        return True

    return model in VALID_MODELS[provider_lower]
