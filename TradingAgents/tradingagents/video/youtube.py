from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import os
import re
import time
from typing import Callable
import unicodedata
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request as UrlRequest, urlopen


YOUTUBE_UPLOAD_SCOPES = (
    "https://www.googleapis.com/auth/youtube.upload",
    "https://www.googleapis.com/auth/youtube.force-ssl",
)
YOUTUBE_PRIVACY_STATUSES = {"private", "unlisted", "public"}
YOUTUBE_AUTH_FLOW_MODES = {"auto", "device", "local-server"}
DEFAULT_YOUTUBE_CATEGORY_ID = "27"
GOOGLE_DEVICE_AUTH_ENDPOINT = "https://oauth2.googleapis.com/device/code"
_ZERO_WIDTH_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]")
_CONTROL_CHAR_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
_ARROW_SEQUENCE_RE = re.compile(r"\s*(?:->|=>|→|←|↔|⇒|➜|➡|⟶|⟹)\s*")


@dataclass(frozen=True)
class YouTubeUploadMetadata:
    title: str
    description: str
    tags: tuple[str, ...] = ()


@dataclass(frozen=True)
class YouTubeMetadataPatch:
    title: str | None = None
    description: str | None = None
    tags: tuple[str, ...] | None = None


@dataclass(frozen=True)
class YouTubeUploadResult:
    video_id: str
    video_url: str
    studio_url: str


class _DeviceAuthorizationPendingError(RuntimeError):
    def __init__(self, error: str, description: str | None = None):
        super().__init__(description or error)
        self.error = error
        self.description = description or error


def default_youtube_token_path() -> Path:
    xdg_config_home = os.environ.get("XDG_CONFIG_HOME")
    base_dir = Path(xdg_config_home).expanduser() if xdg_config_home else Path.home() / ".config"
    return (base_dir / "tradingagents" / "youtube" / "oauth-token.json").resolve()


def resolve_client_secrets_path(path: str | Path | None) -> Path:
    candidate = path or os.environ.get("TRADINGAGENTS_YOUTUBE_CLIENT_SECRETS")
    if not candidate:
        raise ValueError(
            "YouTube upload requires a Google OAuth client secrets JSON file. "
            "Set --client-secrets or TRADINGAGENTS_YOUTUBE_CLIENT_SECRETS."
        )

    resolved = Path(candidate).expanduser().resolve()
    if not resolved.is_file():
        raise FileNotFoundError(f"client secrets JSON not found: {resolved}")
    return resolved


def resolve_token_path(path: str | Path | None) -> Path:
    candidate = path or os.environ.get("TRADINGAGENTS_YOUTUBE_TOKEN_PATH")
    if candidate:
        return Path(candidate).expanduser().resolve()
    return default_youtube_token_path()


def normalize_youtube_auth_flow(value: str | None) -> str:
    normalized = (value or "auto").strip().lower()
    if normalized not in YOUTUBE_AUTH_FLOW_MODES:
        raise ValueError(f"auth_flow must be one of: {', '.join(sorted(YOUTUBE_AUTH_FLOW_MODES))}")
    return normalized


def parse_youtube_metadata_markdown(path: str | Path) -> YouTubeUploadMetadata:
    metadata_path = Path(path).expanduser().resolve()
    text = metadata_path.read_text(encoding="utf-8")
    sections = _parse_markdown_h2_sections(text)

    title = sections.get("标题", "").strip()
    description = sections.get("描述", "").strip()
    tags_block = sections.get("标签建议", "")
    tags = tuple(
        line[2:].strip()
        for line in tags_block.splitlines()
        if line.strip().startswith("- ") and line[2:].strip()
    )

    if not title:
        raise ValueError(f"metadata file is missing a 标题 section: {metadata_path}")

    return validate_upload_metadata(
        YouTubeUploadMetadata(
            title=title,
            description=description,
            tags=tags,
        )
    )


def build_upload_metadata(
    *,
    video_path: str | Path,
    metadata_path: str | Path | None = None,
    title: str | None = None,
    description: str | None = None,
    tags: list[str] | tuple[str, ...] | None = None,
) -> YouTubeUploadMetadata:
    base = parse_youtube_metadata_markdown(metadata_path) if metadata_path else None
    final_title = (title or (base.title if base else "") or Path(video_path).stem).strip()
    final_description = (description if description is not None else (base.description if base else "")).strip()
    final_tags = tuple(tags) if tags else (base.tags if base else ())
    return validate_upload_metadata(
        YouTubeUploadMetadata(
            title=final_title,
            description=final_description,
            tags=final_tags,
        )
    )


def build_update_metadata(
    *,
    metadata_path: str | Path | None = None,
    title: str | None = None,
    description: str | None = None,
    tags: list[str] | tuple[str, ...] | None = None,
) -> YouTubeMetadataPatch:
    base = parse_youtube_metadata_markdown(metadata_path) if metadata_path else None
    final_title = title if title is not None else (base.title if base else None)
    final_description = description if description is not None else (base.description if base else None)
    final_tags = tuple(tags) if tags is not None else (base.tags if base else None)
    return validate_update_metadata(
        YouTubeMetadataPatch(
            title=final_title,
            description=final_description,
            tags=final_tags,
        )
    )


def sanitize_youtube_description(description: str) -> str:
    normalized = unicodedata.normalize("NFKC", description or "")
    normalized = normalized.replace("\r\n", "\n").replace("\r", "\n")
    normalized = _ARROW_SEQUENCE_RE.sub(" - ", normalized)
    normalized = _ZERO_WIDTH_RE.sub("", normalized)

    cleaned_lines: list[str] = []
    blank_line_count = 0
    for raw_line in normalized.split("\n"):
        cleaned_line = _CONTROL_CHAR_RE.sub("", raw_line)
        cleaned_line = re.sub(r"[ \t]+", " ", cleaned_line).strip()
        if not cleaned_line:
            blank_line_count += 1
            if blank_line_count > 1:
                continue
            cleaned_lines.append("")
            continue
        blank_line_count = 0
        cleaned_lines.append(cleaned_line)

    return "\n".join(cleaned_lines).strip()


def validate_upload_metadata(metadata: YouTubeUploadMetadata) -> YouTubeUploadMetadata:
    title = metadata.title.strip()
    description = sanitize_youtube_description(metadata.description)
    tags = tuple(dict.fromkeys(tag.strip() for tag in metadata.tags if tag and tag.strip()))

    if not title:
        raise ValueError("YouTube title cannot be empty")
    if len(title) > 100:
        raise ValueError("YouTube title must be 100 characters or fewer")
    if len(description) > 5000:
        raise ValueError("YouTube description must be 5000 characters or fewer")
    if sum(len(tag) for tag in tags) + max(len(tags) - 1, 0) > 500:
        raise ValueError("YouTube tags exceed the 500-character total limit")

    return YouTubeUploadMetadata(title=title, description=description, tags=tags)


def validate_update_metadata(metadata: YouTubeMetadataPatch) -> YouTubeMetadataPatch:
    title = metadata.title.strip() if metadata.title is not None else None
    description = sanitize_youtube_description(metadata.description) if metadata.description is not None else None
    tags = None
    if metadata.tags is not None:
        tags = tuple(dict.fromkeys(tag.strip() for tag in metadata.tags if tag and tag.strip()))

    if title is not None and not title:
        raise ValueError("YouTube title cannot be empty when provided")
    if title is not None and len(title) > 100:
        raise ValueError("YouTube title must be 100 characters or fewer")
    if description is not None and len(description) > 5000:
        raise ValueError("YouTube description must be 5000 characters or fewer")
    if tags is not None and sum(len(tag) for tag in tags) + max(len(tags) - 1, 0) > 500:
        raise ValueError("YouTube tags exceed the 500-character total limit")

    return YouTubeMetadataPatch(title=title, description=description, tags=tags)


def normalize_publish_at(value: str | None) -> str | None:
    if not value:
        return None

    normalized = value.strip()
    candidate = normalized.replace("Z", "+00:00")
    parsed = datetime.fromisoformat(candidate)
    return parsed.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def authenticate_youtube(
    client_secrets_path: str | Path,
    token_path: str | Path,
    *,
    open_browser: bool = True,
    auth_flow: str = "auto",
    device_prompt_callback: Callable[[str, str, int], None] | None = None,
):
    try:
        from google.auth.transport.requests import Request
        from google.oauth2.credentials import Credentials
        from google_auth_oauthlib.flow import InstalledAppFlow
    except ImportError as exc:
        raise RuntimeError(
            "YouTube upload dependencies are missing. Install the video extras with `pip install -e '.[video]'`."
        ) from exc

    client_secrets = Path(client_secrets_path).expanduser().resolve()
    token_file = Path(token_path).expanduser().resolve()
    token_file.parent.mkdir(parents=True, exist_ok=True)
    normalized_auth_flow = normalize_youtube_auth_flow(auth_flow)

    credentials = None
    if token_file.is_file():
        try:
            if not _token_file_has_required_scopes(token_file, YOUTUBE_UPLOAD_SCOPES):
                credentials = None
            else:
                credentials = Credentials.from_authorized_user_file(str(token_file), YOUTUBE_UPLOAD_SCOPES)
        except ValueError:
            credentials = None

    if credentials and credentials.valid:
        return credentials

    if credentials and credentials.expired and credentials.refresh_token:
        credentials.refresh(Request())
    else:
        if normalized_auth_flow == "auto":
            normalized_auth_flow = "local-server"

        if normalized_auth_flow == "local-server":
            flow = InstalledAppFlow.from_client_secrets_file(str(client_secrets), list(YOUTUBE_UPLOAD_SCOPES))
            credentials = flow.run_local_server(port=0, open_browser=open_browser)
        else:
            credentials = _authenticate_youtube_device_flow(
                client_secrets,
                scopes=list(YOUTUBE_UPLOAD_SCOPES),
                device_prompt_callback=device_prompt_callback,
            )

    token_file.write_text(credentials.to_json(), encoding="utf-8")
    return credentials


def upload_youtube_video(
    *,
    video_path: str | Path,
    metadata: YouTubeUploadMetadata,
    client_secrets_path: str | Path,
    token_path: str | Path,
    privacy_status: str = "private",
    category_id: str = DEFAULT_YOUTUBE_CATEGORY_ID,
    language: str = "zh-CN",
    made_for_kids: bool = False,
    notify_subscribers: bool = False,
    publish_at: str | None = None,
    thumbnail_path: str | Path | None = None,
    open_browser: bool = True,
    auth_flow: str = "auto",
    device_prompt_callback: Callable[[str, str, int], None] | None = None,
    progress_callback: Callable[[float], None] | None = None,
) -> YouTubeUploadResult:
    try:
        from googleapiclient.discovery import build
        from googleapiclient.errors import HttpError as GoogleApiHttpError
        from googleapiclient.http import MediaFileUpload
    except ImportError as exc:
        raise RuntimeError(
            "YouTube upload dependencies are missing. Install the video extras with `pip install -e '.[video]'`."
        ) from exc

    resolved_video_path = Path(video_path).expanduser().resolve()
    if not resolved_video_path.is_file():
        raise FileNotFoundError(f"video file not found: {resolved_video_path}")

    metadata = validate_upload_metadata(metadata)

    normalized_privacy = privacy_status.strip().lower()
    if normalized_privacy not in YOUTUBE_PRIVACY_STATUSES:
        raise ValueError(f"privacy_status must be one of: {', '.join(sorted(YOUTUBE_PRIVACY_STATUSES))}")

    normalized_publish_at = normalize_publish_at(publish_at)
    if normalized_publish_at and normalized_privacy != "private":
        raise ValueError("publish_at can only be used when privacy_status is private")

    credentials = authenticate_youtube(
        client_secrets_path,
        token_path,
        open_browser=open_browser,
        auth_flow=auth_flow,
        device_prompt_callback=device_prompt_callback,
    )
    youtube = build("youtube", "v3", credentials=credentials, cache_discovery=False)

    body = _drop_none(
        {
            "snippet": {
                "title": metadata.title,
                "description": metadata.description,
                "tags": list(metadata.tags) or None,
                "categoryId": str(category_id),
                "defaultLanguage": language,
                "defaultAudioLanguage": language,
            },
            "status": {
                "privacyStatus": normalized_privacy,
                "selfDeclaredMadeForKids": made_for_kids,
                "publishAt": normalized_publish_at,
            },
        }
    )

    insert_request = youtube.videos().insert(
        part="snippet,status",
        body=body,
        media_body=MediaFileUpload(str(resolved_video_path), chunksize=8 * 1024 * 1024, resumable=True),
        notifySubscribers=notify_subscribers,
    )

    response = None
    while response is None:
        status, response = insert_request.next_chunk()
        if status and progress_callback:
            progress_callback(float(status.progress()))

    video_id = response["id"]

    if thumbnail_path:
        resolved_thumbnail_path = Path(thumbnail_path).expanduser().resolve()
        if not resolved_thumbnail_path.is_file():
            raise FileNotFoundError(f"thumbnail file not found: {resolved_thumbnail_path}")
        try:
            youtube.thumbnails().set(
                videoId=video_id,
                media_body=MediaFileUpload(str(resolved_thumbnail_path)),
            ).execute()
        except GoogleApiHttpError as exc:
            raise _build_thumbnail_permission_error(exc) from exc

    return YouTubeUploadResult(
        video_id=video_id,
        video_url=f"https://www.youtube.com/watch?v={video_id}",
        studio_url=f"https://studio.youtube.com/video/{video_id}/edit",
    )


def update_youtube_video(
    *,
    video_id: str,
    metadata: YouTubeMetadataPatch,
    client_secrets_path: str | Path,
    token_path: str | Path,
    privacy_status: str | None = None,
    category_id: str | None = None,
    language: str | None = None,
    made_for_kids: bool | None = None,
    thumbnail_path: str | Path | None = None,
    open_browser: bool = True,
    auth_flow: str = "auto",
    device_prompt_callback: Callable[[str, str, int], None] | None = None,
) -> YouTubeUploadResult:
    try:
        from googleapiclient.discovery import build
        from googleapiclient.errors import HttpError as GoogleApiHttpError
        from googleapiclient.http import MediaFileUpload
    except ImportError as exc:
        raise RuntimeError(
            "YouTube upload dependencies are missing. Install the video extras with `pip install -e '.[video]'`."
        ) from exc

    resolved_video_id = video_id.strip()
    if not resolved_video_id:
        raise ValueError("video_id cannot be empty")

    credentials = authenticate_youtube(
        client_secrets_path,
        token_path,
        open_browser=open_browser,
        auth_flow=auth_flow,
        device_prompt_callback=device_prompt_callback,
    )
    youtube = build("youtube", "v3", credentials=credentials, cache_discovery=False)

    current_response = youtube.videos().list(part="snippet,status", id=resolved_video_id).execute()
    items = current_response.get("items") or []
    if not items:
        raise ValueError(f"video not found or not accessible: {resolved_video_id}")

    current_item = items[0]
    current_snippet = current_item.get("snippet") or {}
    current_status = current_item.get("status") or {}

    merged_metadata = validate_upload_metadata(
        YouTubeUploadMetadata(
            title=metadata.title if metadata.title is not None else str(current_snippet.get("title") or "").strip(),
            description=(
                metadata.description
                if metadata.description is not None
                else str(current_snippet.get("description") or "").strip()
            ),
            tags=(
                metadata.tags
                if metadata.tags is not None
                else tuple(current_snippet.get("tags") or ())
            ),
        )
    )

    normalized_privacy = str(current_status.get("privacyStatus") or "private").strip().lower()
    if privacy_status is not None:
        normalized_privacy = privacy_status.strip().lower()
    if normalized_privacy not in YOUTUBE_PRIVACY_STATUSES:
        raise ValueError(f"privacy_status must be one of: {', '.join(sorted(YOUTUBE_PRIVACY_STATUSES))}")

    resolved_language = (
        language
        or str(current_snippet.get("defaultLanguage") or "").strip()
        or str(current_snippet.get("defaultAudioLanguage") or "").strip()
        or "zh-CN"
    )
    resolved_category_id = str(category_id or current_snippet.get("categoryId") or DEFAULT_YOUTUBE_CATEGORY_ID)
    resolved_made_for_kids = (
        bool(made_for_kids)
        if made_for_kids is not None
        else bool(current_status.get("selfDeclaredMadeForKids", False))
    )
    existing_publish_at = current_status.get("publishAt")
    publish_at = existing_publish_at if normalized_privacy == "private" else None

    body = _drop_none(
        {
            "id": resolved_video_id,
            "snippet": {
                "title": merged_metadata.title,
                "description": merged_metadata.description,
                "tags": list(merged_metadata.tags) or None,
                "categoryId": resolved_category_id,
                "defaultLanguage": resolved_language,
                "defaultAudioLanguage": resolved_language,
            },
            "status": {
                "privacyStatus": normalized_privacy,
                "selfDeclaredMadeForKids": resolved_made_for_kids,
                "publishAt": publish_at,
            },
        }
    )

    youtube.videos().update(part="snippet,status", body=body).execute()

    if thumbnail_path:
        resolved_thumbnail_path = Path(thumbnail_path).expanduser().resolve()
        if not resolved_thumbnail_path.is_file():
            raise FileNotFoundError(f"thumbnail file not found: {resolved_thumbnail_path}")
        try:
            youtube.thumbnails().set(
                videoId=resolved_video_id,
                media_body=MediaFileUpload(str(resolved_thumbnail_path)),
            ).execute()
        except GoogleApiHttpError as exc:
            raise _build_thumbnail_permission_error(exc) from exc

    return YouTubeUploadResult(
        video_id=resolved_video_id,
        video_url=f"https://www.youtube.com/watch?v={resolved_video_id}",
        studio_url=f"https://studio.youtube.com/video/{resolved_video_id}/edit",
    )


def _parse_markdown_h2_sections(markdown: str) -> dict[str, str]:
    sections: dict[str, str] = {}
    matches = list(re.finditer(r"^##\s+(.+?)\s*$", markdown, flags=re.MULTILINE))
    for index, match in enumerate(matches):
        heading = match.group(1).strip()
        start = match.end()
        end = matches[index + 1].start() if index + 1 < len(matches) else len(markdown)
        sections[heading] = markdown[start:end].strip()
    return sections


def _drop_none(payload: dict) -> dict:
    cleaned: dict = {}
    for key, value in payload.items():
        if isinstance(value, dict):
            nested = _drop_none(value)
            if nested:
                cleaned[key] = nested
            continue
        if value is None:
            continue
        cleaned[key] = value
    return cleaned


def _authenticate_youtube_device_flow(
    client_secrets_path: str | Path,
    *,
    scopes: list[str],
    device_prompt_callback: Callable[[str, str, int], None] | None = None,
):
    try:
        from google.oauth2.credentials import Credentials
    except ImportError as exc:
        raise RuntimeError(
            "YouTube upload dependencies are missing. Install the video extras with `pip install -e '.[video]'`."
        ) from exc

    client_config = _load_client_secrets_config(client_secrets_path)
    device_response = _post_form_json(
        GOOGLE_DEVICE_AUTH_ENDPOINT,
        {
            "client_id": client_config["client_id"],
            "scope": " ".join(scopes),
        },
    )

    device_code = str(device_response.get("device_code", "")).strip()
    user_code = str(device_response.get("user_code", "")).strip()
    verification_uri = str(
        device_response.get("verification_uri") or device_response.get("verification_url") or ""
    ).strip()
    verification_uri_complete = str(
        device_response.get("verification_uri_complete")
        or device_response.get("verification_url_complete")
        or verification_uri
    ).strip()
    expires_in = int(device_response.get("expires_in", 900))
    interval = max(1, int(device_response.get("interval", 5)))

    if not device_code or not user_code or not verification_uri:
        raise RuntimeError("Google device authorization did not return the expected verification details.")

    if device_prompt_callback is not None:
        device_prompt_callback(verification_uri_complete, user_code, expires_in)

    deadline = time.monotonic() + expires_in
    token_response: dict | None = None
    while time.monotonic() < deadline:
        time.sleep(interval)
        try:
            token_response = _post_form_json(
                client_config["token_uri"],
                {
                    "client_id": client_config["client_id"],
                    "client_secret": client_config["client_secret"],
                    "device_code": device_code,
                    "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
                },
            )
            break
        except _DeviceAuthorizationPendingError as exc:
            if exc.error == "authorization_pending":
                continue
            if exc.error == "slow_down":
                interval += 5
                continue
            if exc.error == "access_denied":
                raise PermissionError("Google device authorization was denied.") from exc
            if exc.error == "expired_token":
                raise TimeoutError("Google device authorization expired before completion.") from exc
            raise RuntimeError(f"Google device authorization failed: {exc.description}") from exc

    if token_response is None:
        raise TimeoutError("Google device authorization timed out before completion.")

    expiry = datetime.now(timezone.utc) + timedelta(seconds=int(token_response.get("expires_in", 3600)))
    return Credentials(
        token=token_response["access_token"],
        refresh_token=token_response.get("refresh_token"),
        token_uri=client_config["token_uri"],
        client_id=client_config["client_id"],
        client_secret=client_config["client_secret"],
        scopes=scopes,
        expiry=expiry,
    )


def _load_client_secrets_config(client_secrets_path: str | Path) -> dict[str, str]:
    client_secrets = Path(client_secrets_path).expanduser().resolve()
    payload = json.loads(client_secrets.read_text(encoding="utf-8"))
    installed = payload.get("installed")
    if not isinstance(installed, dict):
        raise ValueError(f"Google OAuth client secrets file must contain an installed app config: {client_secrets}")

    client_id = str(installed.get("client_id", "")).strip()
    client_secret = str(installed.get("client_secret", "")).strip()
    token_uri = str(installed.get("token_uri") or "https://oauth2.googleapis.com/token").strip()
    if not client_id or not client_secret:
        raise ValueError(f"Google OAuth client secrets file is missing client_id or client_secret: {client_secrets}")

    return {
        "client_id": client_id,
        "client_secret": client_secret,
        "token_uri": token_uri,
    }


def _post_form_json(url: str, payload: dict[str, str]) -> dict:
    request = UrlRequest(
        url,
        data=urlencode(payload).encode("utf-8"),
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urlopen(request) as response:
            return json.loads(response.read().decode("utf-8"))
    except HTTPError as exc:
        response_text = exc.read().decode("utf-8", errors="replace")
        try:
            error_payload = json.loads(response_text)
        except json.JSONDecodeError as decode_error:
            raise RuntimeError(
                f"Google OAuth request failed with HTTP {exc.code}: {response_text or exc.reason}"
            ) from decode_error

        error = str(error_payload.get("error", "")).strip()
        description = str(error_payload.get("error_description") or error_payload.get("error", "")).strip()
        if error in {"access_denied", "authorization_pending", "expired_token", "slow_down"}:
            raise _DeviceAuthorizationPendingError(error, description) from exc
        if error == "invalid_client" and "invalid client type" in description.lower():
            raise RuntimeError(
                "This Google OAuth client does not support device flow. Use --auth-flow local-server instead."
            ) from exc
        raise RuntimeError(description or f"Google OAuth request failed with HTTP {exc.code}") from exc


def _token_file_has_required_scopes(token_file: str | Path, required_scopes: tuple[str, ...]) -> bool:
    try:
        payload = json.loads(Path(token_file).expanduser().resolve().read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return False

    granted_scopes = payload.get("scopes")
    if not isinstance(granted_scopes, list):
        return False
    normalized_scopes = {str(scope).strip() for scope in granted_scopes if str(scope).strip()}
    return set(required_scopes).issubset(normalized_scopes)


def _build_thumbnail_permission_error(exc: Exception) -> RuntimeError:
    message = str(exc)
    if "custom video thumbnails" in message.lower() or "youtube.thumbnail" in message.lower():
        return RuntimeError(
            "Video metadata was updated, but YouTube rejected the custom thumbnail. "
            "Enable custom thumbnails for the channel first, then rerun `youtube-update --thumbnail-path ...`."
        )
    return RuntimeError(f"Thumbnail upload failed: {message}")