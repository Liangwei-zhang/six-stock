from __future__ import annotations

from pathlib import Path
import subprocess
import wave


def get_ffmpeg_executable() -> str:
    try:
        import imageio_ffmpeg
    except ImportError as exc:
        raise RuntimeError(
            "imageio-ffmpeg is required for video rendering. Install the video extras first."
        ) from exc
    return imageio_ffmpeg.get_ffmpeg_exe()


def run_ffmpeg(arguments: list[str]) -> None:
    executable = get_ffmpeg_executable()
    command = [executable, "-y", *arguments]
    subprocess.run(command, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def wav_duration_seconds(path: str | Path) -> float:
    with wave.open(str(path), "rb") as handle:
        frames = handle.getnframes()
        frame_rate = handle.getframerate() or 1
    return frames / frame_rate


def quote_filter_value(value: str) -> str:
    return f"'{value}'"