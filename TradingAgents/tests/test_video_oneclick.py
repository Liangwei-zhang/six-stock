import tempfile
import unittest
import wave
from pathlib import Path

from tradingagents.video.oneclick import _concatenate_wav_files, _parse_caption_file


def _write_wav(path: Path, *, duration_seconds: float, sample_rate: int = 24000) -> None:
    frame_count = int(duration_seconds * sample_rate)
    silence = b"\x00\x00" * frame_count
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(silence)


class OneClickVideoTests(unittest.TestCase):
    def test_parse_caption_file_supports_srt(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            captions_path = Path(temp_dir) / "captions.srt"
            captions_path.write_text(
                "1\n00:00:00,000 --> 00:00:01,200\n第一句。\n\n2\n00:00:01,200 --> 00:00:02,500\n第二句。\n",
                encoding="utf-8",
            )

            cues = _parse_caption_file(captions_path)

        self.assertEqual(len(cues), 2)
        self.assertEqual(cues[0].text, "第一句。")
        self.assertEqual(cues[0].start_ms, 0)
        self.assertEqual(cues[1].end_ms, 2500)

    def test_parse_caption_file_supports_vtt(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            captions_path = Path(temp_dir) / "captions.vtt"
            captions_path.write_text(
                "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n开场。\n\n00:00:01.000 --> 00:00:02.000\n继续。\n",
                encoding="utf-8",
            )

            cues = _parse_caption_file(captions_path)

        self.assertEqual([cue.text for cue in cues], ["开场。", "继续。"])
        self.assertEqual(cues[1].start_ms, 1000)

    def test_concatenate_wav_files_appends_duration(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            first = temp_root / "first.wav"
            second = temp_root / "second.wav"
            output = temp_root / "combined.wav"
            _write_wav(first, duration_seconds=0.5)
            _write_wav(second, duration_seconds=0.25)

            result = _concatenate_wav_files([first, second], output)

            with wave.open(str(result), "rb") as handle:
                duration = handle.getnframes() / handle.getframerate()

            self.assertTrue(result.is_file())

        self.assertAlmostEqual(duration, 0.75, places=2)


if __name__ == "__main__":
    unittest.main()