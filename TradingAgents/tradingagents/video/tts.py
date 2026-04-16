from __future__ import annotations

import asyncio
import base64
from dataclasses import dataclass, asdict
import os
from pathlib import Path
import tempfile
import wave

import requests

from .ffmpeg_utils import run_ffmpeg, wav_duration_seconds
from .package_io import load_scene_manifest, resolve_package_paths, write_json


TTS_PROVIDER_ALIASES = {
    "google": "gtts",
    "minmax": "minimax",
}

SUPPORTED_TTS_PROVIDERS = ("edge", "gtts", "openai", "silent", "minimax")
DEFAULT_VIDEO_TTS_PROVIDER = "edge"
DEFAULT_EDGE_TTS_VOICE = "zh-CN-YunxiNeural"
DEFAULT_EDGE_TTS_RATE = "+6%"
DEFAULT_EDGE_TTS_VOLUME = "+0%"
DEFAULT_EDGE_TTS_PITCH = "-10Hz"
DEFAULT_GTTS_LANGUAGE = "zh-CN"
DEFAULT_GTTS_DOMAIN = "com"


@dataclass(frozen=True)
class SceneAudioTiming:
    scene_index: int
    title: str
    duration_seconds: float
    audio_path: str
    narration: str


def synthesize_package_audio(
    package_dir: str | Path,
    *,
    provider: str = DEFAULT_VIDEO_TTS_PROVIDER,
    voice: str = DEFAULT_EDGE_TTS_VOICE,
    rate: str = DEFAULT_EDGE_TTS_RATE,
    volume: str = DEFAULT_EDGE_TTS_VOLUME,
    pitch: str = DEFAULT_EDGE_TTS_PITCH,
    model: str | None = None,
    language: str = DEFAULT_GTTS_LANGUAGE,
    domain: str = DEFAULT_GTTS_DOMAIN,
    api_base_url: str | None = None,
    overwrite: bool = False,
) -> list[SceneAudioTiming]:
    provider = normalize_tts_provider(provider)

    if provider == "edge":
        timings = asyncio.run(
            _synthesize_edge_package_audio(
                package_dir,
                voice=voice,
                rate=rate,
                volume=volume,
                pitch=pitch,
                overwrite=overwrite,
            )
        )
    elif provider == "gtts":
        timings = _synthesize_gtts_package_audio(
            package_dir,
            language=language,
            domain=domain,
            overwrite=overwrite,
        )
    elif provider == "openai":
        timings = _synthesize_openai_package_audio(
            package_dir,
            voice=voice,
            model=model or "gpt-4o-mini-tts",
            api_base_url=api_base_url,
            overwrite=overwrite,
        )
    elif provider == "minimax":
        timings = _synthesize_minimax_package_audio(
            package_dir,
            voice=voice,
            overwrite=overwrite,
        )
    elif provider == "silent":
        timings = _synthesize_silent_package_audio(package_dir, overwrite=overwrite)
    else:
        raise ValueError(f"provider must be one of: {', '.join(SUPPORTED_TTS_PROVIDERS)}")

    _write_timings_and_srt(package_dir, timings)
    return timings


def normalize_tts_provider(provider: str) -> str:
    normalized = provider.strip().lower()
    return TTS_PROVIDER_ALIASES.get(normalized, normalized)


async def _synthesize_edge_package_audio(
    package_dir: str | Path,
    *,
    voice: str,
    rate: str,
    volume: str,
    pitch: str,
    overwrite: bool,
) -> list[SceneAudioTiming]:
    try:
        import edge_tts
    except ImportError as exc:
        raise RuntimeError(
            "edge-tts is required for TTS synthesis. Install the video extras first."
        ) from exc

    manifest = load_scene_manifest(package_dir)
    paths = resolve_package_paths(package_dir)
    paths.audio_dir.mkdir(parents=True, exist_ok=True)
    timings: list[SceneAudioTiming] = []

    for scene in manifest.get("scenes", []):
        scene_index = int(scene["index"])
        wav_path = paths.audio_dir / f"scene-{scene_index:02d}.wav"
        if wav_path.exists() and not overwrite:
            duration = wav_duration_seconds(wav_path)
            timings.append(
                SceneAudioTiming(
                    scene_index=scene_index,
                    title=scene["title"],
                    duration_seconds=duration,
                    audio_path=str(wav_path),
                    narration=scene["narration"],
                )
            )
            continue

        with tempfile.TemporaryDirectory() as temp_dir:
            mp3_path = Path(temp_dir) / f"scene-{scene_index:02d}.mp3"
            communicator = edge_tts.Communicate(
                scene["narration"],
                voice=voice,
                rate=rate,
                volume=volume,
                pitch=pitch,
            )
            await communicator.save(str(mp3_path))
            run_ffmpeg([
                "-i",
                str(mp3_path),
                "-acodec",
                "pcm_s16le",
                "-ar",
                "24000",
                "-ac",
                "1",
                str(wav_path),
            ])

        duration = wav_duration_seconds(wav_path)
        timings.append(
            SceneAudioTiming(
                scene_index=scene_index,
                title=scene["title"],
                duration_seconds=duration,
                audio_path=str(wav_path),
                narration=scene["narration"],
            )
        )
    return timings


def _synthesize_gtts_package_audio(
    package_dir: str | Path,
    *,
    language: str,
    domain: str,
    overwrite: bool,
) -> list[SceneAudioTiming]:
    try:
        from gtts import gTTS
    except ImportError as exc:
        raise RuntimeError(
            "gTTS is required for the gtts provider. Install the video extras first."
        ) from exc

    manifest = load_scene_manifest(package_dir)
    paths = resolve_package_paths(package_dir)
    paths.audio_dir.mkdir(parents=True, exist_ok=True)
    timings: list[SceneAudioTiming] = []

    for scene in manifest.get("scenes", []):
        scene_index = int(scene["index"])
        wav_path = paths.audio_dir / f"scene-{scene_index:02d}.wav"
        if wav_path.exists() and not overwrite:
            timings.append(
                SceneAudioTiming(
                    scene_index=scene_index,
                    title=scene["title"],
                    duration_seconds=wav_duration_seconds(wav_path),
                    audio_path=str(wav_path),
                    narration=scene["narration"],
                )
            )
            continue

        with tempfile.TemporaryDirectory() as temp_dir:
            mp3_path = Path(temp_dir) / f"scene-{scene_index:02d}.mp3"
            gTTS(text=scene["narration"], lang=language, tld=domain).save(str(mp3_path))
            _convert_audio_to_wav(mp3_path, wav_path)

        timings.append(
            SceneAudioTiming(
                scene_index=scene_index,
                title=scene["title"],
                duration_seconds=wav_duration_seconds(wav_path),
                audio_path=str(wav_path),
                narration=scene["narration"],
            )
        )
    return timings


def _synthesize_openai_package_audio(
    package_dir: str | Path,
    *,
    voice: str,
    model: str,
    api_base_url: str | None,
    overwrite: bool,
) -> list[SceneAudioTiming]:
    api_key = os.getenv("OPENAI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("OPENAI_API_KEY is required for the openai TTS provider.")

    effective_voice = voice if voice and not voice.startswith("zh-") else "alloy"
    base_url = (api_base_url or os.getenv("OPENAI_BASE_URL") or "https://api.openai.com/v1").rstrip("/")

    manifest = load_scene_manifest(package_dir)
    paths = resolve_package_paths(package_dir)
    paths.audio_dir.mkdir(parents=True, exist_ok=True)
    timings: list[SceneAudioTiming] = []

    for scene in manifest.get("scenes", []):
        scene_index = int(scene["index"])
        wav_path = paths.audio_dir / f"scene-{scene_index:02d}.wav"
        if wav_path.exists() and not overwrite:
            timings.append(
                SceneAudioTiming(
                    scene_index=scene_index,
                    title=scene["title"],
                    duration_seconds=wav_duration_seconds(wav_path),
                    audio_path=str(wav_path),
                    narration=scene["narration"],
                )
            )
            continue

        with tempfile.TemporaryDirectory() as temp_dir:
            mp3_path = Path(temp_dir) / f"scene-{scene_index:02d}.mp3"
            response = requests.post(
                f"{base_url}/audio/speech",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": model,
                    "voice": effective_voice,
                    "input": scene["narration"],
                    "response_format": "mp3",
                },
                timeout=180,
            )
            response.raise_for_status()
            mp3_path.write_bytes(response.content)
            _convert_audio_to_wav(mp3_path, wav_path)

        timings.append(
            SceneAudioTiming(
                scene_index=scene_index,
                title=scene["title"],
                duration_seconds=wav_duration_seconds(wav_path),
                audio_path=str(wav_path),
                narration=scene["narration"],
            )
        )
    return timings


def _synthesize_silent_package_audio(package_dir: str | Path, *, overwrite: bool) -> list[SceneAudioTiming]:
    manifest = load_scene_manifest(package_dir)
    paths = resolve_package_paths(package_dir)
    paths.audio_dir.mkdir(parents=True, exist_ok=True)
    timings: list[SceneAudioTiming] = []

    for scene in manifest.get("scenes", []):
        scene_index = int(scene["index"])
        wav_path = paths.audio_dir / f"scene-{scene_index:02d}.wav"
        if not wav_path.exists() or overwrite:
            _write_silent_wav(wav_path, duration_seconds=float(scene["duration_seconds"]))
        timings.append(
            SceneAudioTiming(
                scene_index=scene_index,
                title=scene["title"],
                duration_seconds=wav_duration_seconds(wav_path),
                audio_path=str(wav_path),
                narration=scene["narration"],
            )
        )
    return timings


def _convert_audio_to_wav(source_path: Path, wav_path: Path) -> None:
    run_ffmpeg(
        [
            "-i",
            str(source_path),
            "-acodec",
            "pcm_s16le",
            "-ar",
            "24000",
            "-ac",
            "1",
            str(wav_path),
        ]
    )


def _write_silent_wav(path: Path, *, duration_seconds: float, sample_rate: int = 24000) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    frame_count = int(duration_seconds * sample_rate)
    silence = b"\x00\x00" * frame_count
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(silence)


def _write_timings_and_srt(package_dir: str | Path, timings: list[SceneAudioTiming]) -> None:
    paths = resolve_package_paths(package_dir)
    write_json(paths.timings_path, [asdict(item) for item in timings])
    paths.captions_path.write_text(_render_srt_from_timings(timings), encoding="utf-8")


def _render_srt_from_timings(timings: list[SceneAudioTiming]) -> str:
    entries: list[str] = []
    cursor = 0.0
    index = 1
    for timing in timings:
        chunks = _split_subtitle_chunks(timing.narration)
        total_chars = sum(len(chunk) for chunk in chunks) or 1
        for chunk in chunks:
            chunk_duration = timing.duration_seconds * (len(chunk) / total_chars)
            start = cursor
            end = cursor + chunk_duration
            entries.append(
                "\n".join(
                    [
                        str(index),
                        f"{_format_srt_timestamp(start)} --> {_format_srt_timestamp(end)}",
                        chunk,
                    ]
                )
            )
            cursor = end
            index += 1
    return "\n\n".join(entries) + "\n"


def _split_subtitle_chunks(text: str) -> list[str]:
    import re

    raw_chunks = [chunk.strip() for chunk in re.split(r"(?<=[。！？；])", text) if chunk.strip()]
    chunks: list[str] = []
    buffer = ""
    for chunk in raw_chunks:
        if len(buffer) + len(chunk) <= 34:
            buffer += chunk
        else:
            if buffer:
                chunks.append(buffer)
            buffer = chunk
    if buffer:
        chunks.append(buffer)
    return chunks or [text.strip()]


def _format_srt_timestamp(seconds: float) -> str:
    total_milliseconds = int(round(seconds * 1000))
    hours, remainder = divmod(total_milliseconds, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    secs, milliseconds = divmod(remainder, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{milliseconds:03d}"


async def _synthesize_edge_scene_audio(
    narration: str,
    *,
    mp3_path: Path,
    voice: str,
    rate: str,
    volume: str,
    pitch: str,
) -> None:
    try:
        import edge_tts
    except ImportError as exc:
        raise RuntimeError(
            "edge-tts is required for the fallback TTS path. Install the video extras first."
        ) from exc

    communicator = edge_tts.Communicate(
        narration,
        voice=voice,
        rate=rate,
        volume=volume,
        pitch=pitch,
    )
    await communicator.save(str(mp3_path))


def _synthesize_minimax_package_audio(
    package_dir: str | Path,
    *,
    voice: str,
    overwrite: bool,
) -> list[SceneAudioTiming]:
    api_key = os.getenv("MINIMAX_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("MINIMAX_API_KEY is required for the minimax TTS provider.")

    manifest = load_scene_manifest(package_dir)
    paths = resolve_package_paths(package_dir)
    paths.audio_dir.mkdir(parents=True, exist_ok=True)
    timings: list[SceneAudioTiming] = []

    for scene in manifest.get("scenes", []):
        scene_index = int(scene["index"])
        wav_path = paths.audio_dir / f"scene-{scene_index:02d}.wav"
        if wav_path.exists() and not overwrite:
            timings.append(
                SceneAudioTiming(
                    scene_index=scene_index,
                    title=scene["title"],
                    duration_seconds=wav_duration_seconds(wav_path),
                    audio_path=str(wav_path),
                    narration=scene["narration"],
                )
            )
            continue

        with tempfile.TemporaryDirectory() as temp_dir:
            source_audio_path = Path(temp_dir) / f"scene-{scene_index:02d}.mp3"
            audio_written = False

            try:
                response = requests.post(
                    "https://api.minimax.chat/v1/t2a_v2",
                    headers={
                        "Authorization": f"Bearer {api_key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": "speech-01-turbo",
                        "text": scene["narration"],
                        "stream": False,
                        "voice_setting": {"voice_id": "male-qn-qingse"},
                    },
                    timeout=180,
                )
                response.raise_for_status()
                payload = response.json()
                encoded_audio = None
                if isinstance(payload.get("data"), dict):
                    encoded_audio = payload["data"].get("audio")
                if not encoded_audio:
                    encoded_audio = payload.get("audio")
                if encoded_audio:
                    source_audio_path.write_bytes(base64.b64decode(encoded_audio))
                    audio_written = True
            except Exception:
                audio_written = False

            if not audio_written:
                asyncio.run(
                    _synthesize_edge_scene_audio(
                        scene["narration"],
                        mp3_path=source_audio_path,
                        voice=voice or DEFAULT_EDGE_TTS_VOICE,
                        rate=DEFAULT_EDGE_TTS_RATE,
                        volume=DEFAULT_EDGE_TTS_VOLUME,
                        pitch=DEFAULT_EDGE_TTS_PITCH,
                    )
                )

            _convert_audio_to_wav(source_audio_path, wav_path)

        timings.append(
            SceneAudioTiming(
                scene_index=scene_index,
                title=scene["title"],
                duration_seconds=wav_duration_seconds(wav_path),
                audio_path=str(wav_path),
                narration=scene["narration"],
            )
        )

    return timings
