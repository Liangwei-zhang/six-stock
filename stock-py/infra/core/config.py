from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path
from typing import Any

from pydantic import AliasChoices, Field, ValidationInfo, field_validator, model_validator
from pydantic_settings import BaseSettings, PydanticBaseSettingsSource, SettingsConfigDict

DEFAULT_PUBLIC_API_HOST = "0.0.0.0"  # nosec B104 - service containers bind externally by default
DEFAULT_ADMIN_API_HOST = "0.0.0.0"  # nosec B104 - service containers bind externally by default
DEFAULT_SECRET_KEY = "change-me-in-production"  # nosec B105 - explicit bootstrap sentinel
DEFAULT_TRADE_LINK_SECRET = (
    "change-me-trade-link-secret"  # nosec B105 - explicit bootstrap sentinel
)


def resolve_file_backed_env_value(field: Any, field_name: str) -> str | None:
    aliases = list(getattr(getattr(field, "validation_alias", None), "choices", []))
    aliases.append(field_name.upper())
    seen: set[str] = set()
    for alias in aliases:
        env_key = str(alias).strip()
        if not env_key or env_key in seen:
            continue
        seen.add(env_key)
        file_path = os.getenv(f"{env_key}_FILE")
        if not file_path:
            continue
        return Path(file_path).read_text(encoding="utf-8").strip()
    return None


class FileBackedEnvSettingsSource(PydanticBaseSettingsSource):
    def get_field_value(self, field, field_name: str) -> tuple[Any, str, bool]:
        payload = resolve_file_backed_env_value(field, field_name)
        if payload is not None:
            return payload, field_name, False
        return None, field_name, False

    def __call__(self) -> dict[str, Any]:
        data: dict[str, Any] = {}
        for field_name, field in self.settings_cls.model_fields.items():
            value, key, value_is_complex = self.get_field_value(field, field_name)
            if value is None:
                continue
            prepared = self.prepare_field_value(key, field, value, value_is_complex)
            if prepared is not None:
                data[key] = prepared
        return data


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
        populate_by_name=True,
        validate_by_name=True,
    )

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        return (
            init_settings,
            env_settings,
            dotenv_settings,
            file_secret_settings,
            FileBackedEnvSettingsSource(settings_cls),
        )

    @field_validator("*", mode="before")
    @classmethod
    def prefer_file_backed_env(cls, value: Any, info: ValidationInfo) -> Any:
        field_name = getattr(info, "field_name", None)
        if not field_name:
            return value
        field = cls.model_fields.get(field_name)
        if field is None:
            return value
        override = resolve_file_backed_env_value(field, field_name)
        return override if override is not None else value

    project_name: str = Field(
        default="StockPy API",
        validation_alias=AliasChoices("PROJECT_NAME"),
    )
    environment: str = Field(
        default="development",
        validation_alias=AliasChoices("ENVIRONMENT"),
    )
    debug: bool = Field(default=True, validation_alias=AliasChoices("DEBUG"))
    version: str = Field(default="1.0.0", validation_alias=AliasChoices("VERSION"))
    log_level: str = Field(default="INFO", validation_alias=AliasChoices("LOG_LEVEL"))

    public_api_host: str = Field(
        default=DEFAULT_PUBLIC_API_HOST,
        validation_alias=AliasChoices("PUBLIC_API_HOST", "HOST"),
    )
    public_api_port: int = Field(
        default=8000,
        validation_alias=AliasChoices("PUBLIC_API_PORT", "PORT"),
    )
    admin_api_host: str = Field(
        default=DEFAULT_ADMIN_API_HOST,
        validation_alias=AliasChoices("ADMIN_API_HOST"),
    )
    admin_api_port: int = Field(
        default=8001,
        validation_alias=AliasChoices("ADMIN_API_PORT"),
    )
    allowed_origins: list[str] = Field(
        default_factory=lambda: ["*"],
        validation_alias=AliasChoices("ALLOWED_ORIGINS"),
    )

    database_url: str = Field(
        default="postgresql+asyncpg://user:password@localhost:5432/stock_py",
        validation_alias=AliasChoices("DATABASE_URL"),
    )
    database_pool_mode: str = Field(
        default="direct",
        validation_alias=AliasChoices("DATABASE_POOL_MODE"),
    )
    database_echo: bool = Field(
        default=False,
        validation_alias=AliasChoices("DATABASE_ECHO"),
    )
    pgbouncer_admin_url: str = Field(
        default="",
        validation_alias=AliasChoices("PGBOUNCER_ADMIN_URL"),
    )
    redis_url: str = Field(
        default="redis://localhost:6379/0",
        validation_alias=AliasChoices("REDIS_URL"),
    )
    cache_fill_lock_ttl_seconds: int = Field(
        default=15,
        validation_alias=AliasChoices("CACHE_FILL_LOCK_TTL_SECONDS"),
    )
    cache_fill_lock_wait_timeout_ms: int = Field(
        default=1000,
        validation_alias=AliasChoices("CACHE_FILL_LOCK_WAIT_TIMEOUT_MS"),
    )
    cache_fill_lock_poll_interval_ms: int = Field(
        default=50,
        validation_alias=AliasChoices("CACHE_FILL_LOCK_POLL_INTERVAL_MS"),
    )
    cache_fill_lock_refresh_interval_ms: int = Field(
        default=5000,
        validation_alias=AliasChoices("CACHE_FILL_LOCK_REFRESH_INTERVAL_MS"),
    )
    account_dashboard_cache_ttl_seconds: int = Field(
        default=30,
        validation_alias=AliasChoices("ACCOUNT_DASHBOARD_CACHE_TTL_SECONDS"),
    )
    account_profile_cache_ttl_seconds: int = Field(
        default=30,
        validation_alias=AliasChoices("ACCOUNT_PROFILE_CACHE_TTL_SECONDS"),
    )
    trade_info_cache_ttl_seconds: int = Field(
        default=30,
        validation_alias=AliasChoices("TRADE_INFO_CACHE_TTL_SECONDS"),
    )
    push_devices_cache_ttl_seconds: int = Field(
        default=30,
        validation_alias=AliasChoices("PUSH_DEVICES_CACHE_TTL_SECONDS"),
    )
    email_code_cleanup_interval_seconds: int = Field(
        default=300,
        validation_alias=AliasChoices("EMAIL_CODE_CLEANUP_INTERVAL_SECONDS"),
    )

    secret_key: str = Field(
        default=DEFAULT_SECRET_KEY,
        validation_alias=AliasChoices("SECRET_KEY"),
    )
    algorithm: str = Field(default="HS256", validation_alias=AliasChoices("ALGORITHM"))
    access_token_expire_minutes: int = Field(
        default=30,
        validation_alias=AliasChoices("ACCESS_TOKEN_EXPIRE_MINUTES"),
    )
    rate_limit_per_minute: int = Field(
        default=60,
        validation_alias=AliasChoices("RATE_LIMIT_PER_MINUTE"),
    )
    idempotency_ttl_seconds: int = Field(
        default=86_400,
        validation_alias=AliasChoices("IDEMPOTENCY_TTL_SECONDS"),
    )
    scheduler_heartbeat_seconds: int = Field(
        default=30,
        validation_alias=AliasChoices("SCHEDULER_HEARTBEAT_SECONDS"),
    )
    scanner_poll_interval_seconds: float = Field(
        default=300.0,
        validation_alias=AliasChoices("SCANNER_POLL_INTERVAL_SECONDS"),
    )
    scanner_snapshot_bar_limit: int = Field(
        default=60,
        validation_alias=AliasChoices("SCANNER_SNAPSHOT_BAR_LIMIT"),
    )
    scanner_forecast_context_bar_limit: int = Field(
        default=240,
        validation_alias=AliasChoices("SCANNER_FORECAST_CONTEXT_BAR_LIMIT"),
    )
    scanner_projection_forecast_enabled: bool = Field(
        default=False,
        validation_alias=AliasChoices("SCANNER_PROJECTION_FORECAST_ENABLED"),
    )
    scanner_projection_lookback_bars: int = Field(
        default=120,
        validation_alias=AliasChoices("SCANNER_PROJECTION_LOOKBACK_BARS"),
    )
    scanner_projection_min_history_bars: int = Field(
        default=60,
        validation_alias=AliasChoices("SCANNER_PROJECTION_MIN_HISTORY_BARS"),
    )
    scanner_projection_horizon_bars: int = Field(
        default=5,
        validation_alias=AliasChoices("SCANNER_PROJECTION_HORIZON_BARS"),
    )
    scanner_kronos_enabled: bool = Field(
        default=False,
        validation_alias=AliasChoices("SCANNER_KRONOS_ENABLED"),
    )
    scanner_kronos_base_url: str = Field(
        default="",
        validation_alias=AliasChoices("SCANNER_KRONOS_BASE_URL"),
    )
    scanner_kronos_timeout_seconds: float = Field(
        default=10.0,
        validation_alias=AliasChoices("SCANNER_KRONOS_TIMEOUT_SECONDS"),
    )
    scanner_kronos_min_history_bars: int = Field(
        default=60,
        validation_alias=AliasChoices("SCANNER_KRONOS_MIN_HISTORY_BARS"),
    )
    scanner_fingpt_enabled: bool = Field(
        default=False,
        validation_alias=AliasChoices("SCANNER_FINGPT_ENABLED"),
    )
    scanner_fingpt_base_url: str = Field(
        default="",
        validation_alias=AliasChoices("SCANNER_FINGPT_BASE_URL"),
    )
    scanner_fingpt_timeout_seconds: float = Field(
        default=10.0,
        validation_alias=AliasChoices("SCANNER_FINGPT_TIMEOUT_SECONDS"),
    )
    vnpy_bridge_base_url: str = Field(
        default="",
        validation_alias=AliasChoices("VNPY_BRIDGE_BASE_URL"),
    )
    vnpy_bridge_timeout_seconds: float = Field(
        default=10.0,
        validation_alias=AliasChoices("VNPY_BRIDGE_TIMEOUT_SECONDS"),
    )
    paper_account_enabled: bool = Field(
        default=False,
        validation_alias=AliasChoices("PAPER_ACCOUNT_ENABLED"),
    )
    paper_account_id: str = Field(
        default="paper-default",
        validation_alias=AliasChoices("PAPER_ACCOUNT_ID"),
    )
    paper_account_initial_cash: float = Field(
        default=100000.0,
        validation_alias=AliasChoices("PAPER_ACCOUNT_INITIAL_CASH"),
    )
    http_timeout_seconds: float = Field(
        default=10.0,
        validation_alias=AliasChoices("HTTP_TIMEOUT_SECONDS"),
    )
    tradingagents_base_url: str = Field(
        default="http://127.0.0.1:8020",
        validation_alias=AliasChoices("TRADINGAGENTS_BASE_URL"),
    )
    tradingagents_api_key: str = Field(
        default="",
        validation_alias=AliasChoices("TRADINGAGENTS_API_KEY"),
    )
    tradingagents_timeout_seconds: float = Field(
        default=30.0,
        validation_alias=AliasChoices("TRADINGAGENTS_TIMEOUT_SECONDS"),
    )
    tradingagents_poll_include_full_result_payload: bool = Field(
        default=False,
        validation_alias=AliasChoices("TRADINGAGENTS_POLL_INCLUDE_FULL_RESULT_PAYLOAD"),
    )
    tradingagents_webhook_auth_token: str = Field(
        default="",
        validation_alias=AliasChoices("TRADINGAGENTS_WEBHOOK_AUTH_TOKEN"),
    )
    tradingagents_webhook_secret: str = Field(
        default="",
        validation_alias=AliasChoices("TRADINGAGENTS_WEBHOOK_SECRET"),
    )
    stock_alert_bridge_enabled: bool = Field(
        default=False,
        validation_alias=AliasChoices("STOCK_ALERT_BRIDGE_ENABLED"),
    )
    stock_alert_bridge_base_url: str = Field(
        default="",
        validation_alias=AliasChoices("STOCK_ALERT_BRIDGE_BASE_URL"),
    )
    stock_alert_bridge_timeout_seconds: float = Field(
        default=5.0,
        validation_alias=AliasChoices("STOCK_ALERT_BRIDGE_TIMEOUT_SECONDS"),
    )
    trade_link_secret: str = Field(
        default=DEFAULT_TRADE_LINK_SECRET,
        validation_alias=AliasChoices("TRADE_LINK_SECRET"),
    )
    internal_signal_ingest_secret: str = Field(
        default="",
        validation_alias=AliasChoices("INTERNAL_SIGNAL_INGEST_SECRET"),
    )
    internal_sidecar_secret: str = Field(
        default="",
        validation_alias=AliasChoices("INTERNAL_SIDECAR_SECRET"),
    )
    web_push_public_key: str = Field(
        default="",
        validation_alias=AliasChoices("WEB_PUSH_PUBLIC_KEY"),
    )
    web_push_private_key: str = Field(
        default="",
        validation_alias=AliasChoices("WEB_PUSH_PRIVATE_KEY"),
    )
    web_push_subject: str = Field(
        default="mailto:admin@stockpy.com",
        validation_alias=AliasChoices("WEB_PUSH_SUBJECT"),
    )
    smtp_host: str = Field(
        default="",
        validation_alias=AliasChoices("SMTP_HOST"),
    )
    smtp_port: int = Field(
        default=587,
        validation_alias=AliasChoices("SMTP_PORT"),
    )
    smtp_username: str = Field(
        default="",
        validation_alias=AliasChoices("SMTP_USERNAME"),
    )
    smtp_password: str = Field(
        default="",
        validation_alias=AliasChoices("SMTP_PASSWORD"),
    )
    smtp_use_tls: bool = Field(
        default=True,
        validation_alias=AliasChoices("SMTP_USE_TLS"),
    )
    smtp_timeout_seconds: float = Field(
        default=10.0,
        validation_alias=AliasChoices("SMTP_TIMEOUT_SECONDS"),
    )
    email_from_address: str = Field(
        default="noreply@stockpy.local",
        validation_alias=AliasChoices("EMAIL_FROM_ADDRESS"),
    )
    email_from_name: str = Field(
        default="StockPy",
        validation_alias=AliasChoices("EMAIL_FROM_NAME"),
    )
    telegram_bot_token: str = Field(
        default="",
        validation_alias=AliasChoices("TELEGRAM_BOT_TOKEN"),
    )
    telegram_api_base_url: str = Field(
        default="https://api.telegram.org",
        validation_alias=AliasChoices("TELEGRAM_API_BASE_URL"),
    )
    object_storage_root: str = Field(
        default=".local/object-storage",
        validation_alias=AliasChoices("OBJECT_STORAGE_ROOT"),
    )
    object_storage_backend: str = Field(
        default="local",
        validation_alias=AliasChoices("OBJECT_STORAGE_BACKEND"),
    )
    object_storage_bucket: str = Field(
        default="stock-py",
        validation_alias=AliasChoices("OBJECT_STORAGE_BUCKET"),
    )
    object_storage_prefix: str = Field(
        default="",
        validation_alias=AliasChoices("OBJECT_STORAGE_PREFIX"),
    )
    object_storage_endpoint_url: str = Field(
        default="",
        validation_alias=AliasChoices("OBJECT_STORAGE_ENDPOINT_URL"),
    )
    object_storage_region: str = Field(
        default="us-east-1",
        validation_alias=AliasChoices("OBJECT_STORAGE_REGION"),
    )
    object_storage_access_key_id: str = Field(
        default="",
        validation_alias=AliasChoices("OBJECT_STORAGE_ACCESS_KEY_ID"),
    )
    object_storage_secret_access_key: str = Field(
        default="",
        validation_alias=AliasChoices("OBJECT_STORAGE_SECRET_ACCESS_KEY"),
    )
    object_storage_force_path_style: bool = Field(
        default=True,
        validation_alias=AliasChoices("OBJECT_STORAGE_FORCE_PATH_STYLE"),
    )
    analytics_backend: str = Field(
        default="local",
        validation_alias=AliasChoices("ANALYTICS_BACKEND"),
    )
    clickhouse_host: str = Field(
        default="",
        validation_alias=AliasChoices("CLICKHOUSE_HOST"),
    )
    clickhouse_port: int = Field(
        default=8123,
        validation_alias=AliasChoices("CLICKHOUSE_PORT"),
    )
    clickhouse_database: str = Field(
        default="default",
        validation_alias=AliasChoices("CLICKHOUSE_DATABASE"),
    )
    clickhouse_username: str = Field(
        default="default",
        validation_alias=AliasChoices("CLICKHOUSE_USERNAME"),
    )
    clickhouse_password: str = Field(
        default="",
        validation_alias=AliasChoices("CLICKHOUSE_PASSWORD"),
    )
    clickhouse_secure: bool = Field(
        default=False,
        validation_alias=AliasChoices("CLICKHOUSE_SECURE"),
    )
    clickhouse_verify_tls: bool = Field(
        default=True,
        validation_alias=AliasChoices("CLICKHOUSE_VERIFY_TLS"),
    )
    clickhouse_connect_timeout_seconds: float = Field(
        default=10.0,
        validation_alias=AliasChoices("CLICKHOUSE_CONNECT_TIMEOUT_SECONDS"),
    )
    clickhouse_table_ttl_days: int = Field(
        default=180,
        validation_alias=AliasChoices("CLICKHOUSE_TABLE_TTL_DAYS"),
    )
    event_broker_backend: str = Field(
        default="redis",
        validation_alias=AliasChoices("EVENT_BROKER_BACKEND"),
    )
    event_broker_stream_name: str = Field(
        default="stock-py.events",
        validation_alias=AliasChoices("EVENT_BROKER_STREAM_NAME"),
    )
    event_broker_kafka_bootstrap_servers: str = Field(
        default="localhost:9092",
        validation_alias=AliasChoices("EVENT_BROKER_KAFKA_BOOTSTRAP_SERVERS"),
    )
    event_broker_kafka_topic: str = Field(
        default="stock-py.events",
        validation_alias=AliasChoices("EVENT_BROKER_KAFKA_TOPIC"),
    )
    event_broker_kafka_auto_offset_reset: str = Field(
        default="earliest",
        validation_alias=AliasChoices("EVENT_BROKER_KAFKA_AUTO_OFFSET_RESET"),
    )
    event_broker_group_name: str = Field(
        default="stock-py.dispatchers",
        validation_alias=AliasChoices("EVENT_BROKER_GROUP_NAME"),
    )
    event_broker_batch_size: int = Field(
        default=100,
        validation_alias=AliasChoices("EVENT_BROKER_BATCH_SIZE"),
    )
    event_broker_block_ms: int = Field(
        default=1000,
        validation_alias=AliasChoices("EVENT_BROKER_BLOCK_MS"),
    )
    event_broker_claim_idle_ms: int = Field(
        default=30000,
        validation_alias=AliasChoices("EVENT_BROKER_CLAIM_IDLE_MS"),
    )
    event_relay_poll_seconds: float = Field(
        default=1.0,
        validation_alias=AliasChoices("EVENT_RELAY_POLL_SECONDS"),
    )
    event_outbox_max_attempts: int = Field(
        default=3,
        validation_alias=AliasChoices("EVENT_OUTBOX_MAX_ATTEMPTS"),
    )
    notification_fanout_batch_size: int = Field(
        default=1000,
        validation_alias=AliasChoices("NOTIFICATION_FANOUT_BATCH_SIZE"),
    )
    push_dispatch_batch_size: int = Field(
        default=500,
        validation_alias=AliasChoices("PUSH_DISPATCH_BATCH_SIZE"),
    )
    push_dispatch_max_concurrency: int = Field(
        default=100,
        validation_alias=AliasChoices("PUSH_DISPATCH_MAX_CONCURRENCY"),
    )
    retention_worker_poll_seconds: float = Field(
        default=3600.0,
        validation_alias=AliasChoices("RETENTION_WORKER_POLL_SECONDS"),
    )
    retention_cleanup_batch_size: int = Field(
        default=1000,
        validation_alias=AliasChoices("RETENTION_CLEANUP_BATCH_SIZE"),
    )
    retention_message_outbox_retention_days: int = Field(
        default=30,
        validation_alias=AliasChoices("RETENTION_MESSAGE_OUTBOX_RETENTION_DAYS"),
    )
    retention_message_receipt_archive_days: int = Field(
        default=60,
        validation_alias=AliasChoices("RETENTION_MESSAGE_RECEIPT_ARCHIVE_DAYS"),
    )
    retention_event_outbox_retention_days: int = Field(
        default=30,
        validation_alias=AliasChoices("RETENTION_EVENT_OUTBOX_RETENTION_DAYS"),
    )
    retention_partition_archive_enabled: bool = Field(
        default=True,
        validation_alias=AliasChoices("RETENTION_PARTITION_ARCHIVE_ENABLED"),
    )
    retention_partition_archive_max_partitions_per_run: int = Field(
        default=6,
        validation_alias=AliasChoices("RETENTION_PARTITION_ARCHIVE_MAX_PARTITIONS_PER_RUN"),
    )
    retention_notification_partition_retention_days: int = Field(
        default=90,
        validation_alias=AliasChoices("RETENTION_NOTIFICATION_PARTITION_RETENTION_DAYS"),
    )
    retention_receipt_archive_partition_retention_days: int = Field(
        default=180,
        validation_alias=AliasChoices("RETENTION_RECEIPT_ARCHIVE_PARTITION_RETENTION_DAYS"),
    )
    retention_event_outbox_partition_retention_days: int = Field(
        default=90,
        validation_alias=AliasChoices("RETENTION_EVENT_OUTBOX_PARTITION_RETENTION_DAYS"),
    )
    retention_advisory_lock_key: int = Field(
        default=4_202_604,
        validation_alias=AliasChoices("RETENTION_ADVISORY_LOCK_KEY"),
    )
    runtime_metrics_window_minutes: int = Field(
        default=15,
        validation_alias=AliasChoices("RUNTIME_METRICS_WINDOW_MINUTES"),
    )
    runtime_alert_broker_lag_threshold: int = Field(
        default=200,
        validation_alias=AliasChoices("RUNTIME_ALERT_BROKER_LAG_THRESHOLD"),
    )
    runtime_alert_pgbouncer_waiting_clients_threshold: int = Field(
        default=10,
        validation_alias=AliasChoices("RUNTIME_ALERT_PGBOUNCER_WAITING_CLIENTS_THRESHOLD"),
    )
    runtime_alert_redis_memory_percent_threshold: float = Field(
        default=85.0,
        validation_alias=AliasChoices("RUNTIME_ALERT_REDIS_MEMORY_PERCENT_THRESHOLD"),
    )
    runtime_alert_clickhouse_write_failure_rate_threshold: float = Field(
        default=5.0,
        validation_alias=AliasChoices("RUNTIME_ALERT_CLICKHOUSE_WRITE_FAILURE_RATE_THRESHOLD"),
    )
    runtime_alert_object_storage_archive_failure_rate_threshold: float = Field(
        default=5.0,
        validation_alias=AliasChoices(
            "RUNTIME_ALERT_OBJECT_STORAGE_ARCHIVE_FAILURE_RATE_THRESHOLD"
        ),
    )

    @field_validator("allowed_origins", mode="before")
    @classmethod
    def _parse_allowed_origins(cls, value: Any) -> list[str]:
        if value is None or value == "":
            return ["*"]
        if isinstance(value, list):
            return [str(item) for item in value]
        if isinstance(value, str):
            stripped = value.strip()
            if not stripped:
                return ["*"]
            if stripped.startswith("["):
                parsed = json.loads(stripped)
                if isinstance(parsed, list):
                    return [str(item) for item in parsed]
            return [item.strip() for item in stripped.split(",") if item.strip()]
        raise TypeError("ALLOWED_ORIGINS must be a JSON array or comma-separated string")

    @field_validator("database_pool_mode", mode="before")
    @classmethod
    def _parse_database_pool_mode(cls, value: Any) -> str:
        normalized = str(value or "direct").strip().lower()
        if normalized not in {"direct", "pgbouncer"}:
            raise ValueError("DATABASE_POOL_MODE must be either 'direct' or 'pgbouncer'")
        return normalized

    @field_validator("event_broker_backend", mode="before")
    @classmethod
    def _parse_event_broker_backend(cls, value: Any) -> str:
        normalized = str(value or "redis").strip().lower()
        if normalized not in {"redis", "kafka"}:
            raise ValueError("EVENT_BROKER_BACKEND must be either 'redis' or 'kafka'")
        return normalized

    @field_validator("event_broker_kafka_auto_offset_reset", mode="before")
    @classmethod
    def _parse_event_broker_kafka_auto_offset_reset(cls, value: Any) -> str:
        normalized = str(value or "earliest").strip().lower()
        if normalized not in {"earliest", "latest"}:
            raise ValueError(
                "EVENT_BROKER_KAFKA_AUTO_OFFSET_RESET must be either 'earliest' or 'latest'"
            )
        return normalized

    @model_validator(mode="after")
    def validate_production_safety(self) -> "Settings":
        if str(self.environment).strip().lower() != "production":
            return self
        if self.secret_key == DEFAULT_SECRET_KEY:
            raise ValueError("SECRET_KEY must be set in production")
        if self.debug:
            raise ValueError("DEBUG must be False in production")
        if "*" in self.allowed_origins:
            raise ValueError("ALLOWED_ORIGINS must not contain wildcard in production")
        return self

    @classmethod
    def from_env(cls) -> "Settings":
        return cls()


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings.from_env()
