# Report Video Automation

This project now includes a shot-aware report-to-video workflow for TradingAgents markdown reports.

## Browser Video Studio

When the FastAPI service is running, you can now open a browser-based Video Studio at `/studio/video`.

The Studio is designed for the package-first workflow already used by the CLI and service e2e path:

- create a new video package directly from an existing markdown report path, without leaving the browser
- optionally prepare silent narration audio and local HTML screenshot captures during package creation so the new package can move into editing immediately
- discover existing video packages by scanning the workspace, `runtime_reports/`, `results/`, and the configured service artifacts directory
- preview the current `render/final-video.mp4` and the package `report-view.html` side by side
- inspect scenes and shot cards from `scene-manifest.json`
- browse local `materials/` assets and manually bind a specific image or video to a shot
- persist manual selections so they override later auto-matching runs
- search remote providers such as `wikimedia`, `pexels`, and `pixabay` for the currently selected shot, then download a chosen remote asset directly into the package materials directory
- save per-shot render controls such as timeline order, duration weight, camera move, crop bias, motion strength, and video material clip start offset
- trigger a re-render of the selected package directly from the page

If you want the talking-head layout from your sample image, keep the HTML report or captured report shots as the full-screen background and add a package-local presenter asset. Every generated package now includes a `presenter-overlay.json` template plus a `presenter/` directory.

- put a transparent `presenter.png`, `presenter.webm`, or `presenter.mov` into `presenter/` for the cleanest cutout effect
- or put a green-screen `presenter.mp4` into `presenter/` and switch `mode` to `chroma`
- rerender the package and the presenter will be composited in the configured corner over the full-screen HTML/capture background

Studio write actions use the same `X-TradingAgents-Admin-Token` guard as other admin endpoints when the service admin token is configured.

The page only serves files from inside the selected video package, so it can preview package-local media without turning the service into a general file browser.

## What It Produces

Given a report markdown file such as `report.md` or `report-zh.md`, or a report bundle directory / `manifest.json` emitted by the report side, the generator writes a video package containing:

- `storyboard-zh.md`: full scene-by-scene video storyboard with shot breakdowns
- `narration-zh.md`: 6-8 minute Chinese voiceover script
- `scene-manifest.json`: automation-friendly scene manifest with shot plans, shot density, and render-template metadata
- `captions-zh.srt`: subtitle draft derived from the narration
- `youtube-metadata.md`: suggested YouTube title, description, chapters, and tags
- `production-plan.md`: implementation notes for converting the package into a finished video
- `report-view.html`: local HTML snapshot that can be used for screenshot capture even without a running service
- `presenter-overlay.json`: package-local AI presenter overlay template for picture-in-picture narration layouts

After capture, TTS, and render steps, the package also gains:

- `captures/scene-XX.png`: per-scene preview screenshot
- `captures/scene-XX-shot-YY.png`: shot-level screenshots used by the dynamic renderer
- `captures/capture-index.json`: shot-level focus, crop, and motion metadata
- `audio/scene-XX.wav`: per-scene narration audio
- `audio/timings.json`: actual scene audio durations
- `render/final-video.mp4`: final composed video

When the input comes from a report bundle, the media workflow prefers the bundle metadata and document paths rather than relying only on markdown heading parsing. The current report bundle baseline now includes:

- `manifest.json`: canonical report bundle entrypoint with `schemaVersion`, job metadata, document inventory, and artifact inventory
- `analysis-result.json`: structured analysis payload for downstream automation
- `report.md` and `report.html`: primary English report artifacts
- `report-zh.md` and `report-zh.html`: translated report artifacts when translation is enabled

To get a result close to your reference effect, the practical setup is:

- let the report HTML or captured report shots fill the whole 16:9 frame
- generate or prepare a separate AI presenter clip with transparent background or chroma background
- save it under `presenter/` and tweak `presenter-overlay.json`
- rerender so the narrator appears as an overlaid talking head while the HTML remains the main full-screen content

## Install Requirements

Install the optional video stack:

```bash
uv pip install --python .venv/bin/python -e '.[video]'
```

The YouTube upload commands use Google OAuth. Do not paste your Google account password into scripts or environment variables. Instead, create a Desktop OAuth client in Google Cloud Console, enable YouTube Data API v3, and download the client secrets JSON.

If the OAuth consent screen is still in Testing mode, the Google account you use to sign in must be added as a test user in Google Auth Platform / OAuth consent screen. Otherwise Google will stop the flow with 403 access_denied and a message saying the app has not completed verification.

Install the Chromium browser used by Playwright:

```bash
.venv/bin/python -m playwright install chromium
```

## CLI Usage

Run the standalone package generator:

```bash
tradingagents-video-package generate /absolute/path/to/report-zh.md
```

The same command also accepts a report bundle directory or a bundle `manifest.json` path:

```bash
tradingagents-video-package generate /absolute/path/to/report_bundle
tradingagents-video-package generate /absolute/path/to/report_bundle/manifest.json
```

Optional flags:

```bash
tradingagents-video-package generate /absolute/path/to/report-zh.md \
  --output-dir /absolute/path/to/video_package \
  --service-base-url http://127.0.0.1:8020 \
  --target-minutes 7.25 \
  --shot-density detailed \
  --render-template editorial_v1
```

If `--service-base-url` is omitted, the generator will infer the local service URL from `.env` when possible.

Capture shot-aware screenshots:

```bash
tradingagents-video-package capture /absolute/path/to/video_package --shot-padding 24
```

Generate voiceover audio:

```bash
tradingagents-video-package tts /absolute/path/to/video_package --provider edge
```

Supported providers are `edge`, `gtts`, `openai`, and `silent`.

Use `--provider silent` for offline or CI verification. For `gtts`, `--language` and `--domain` are available. For `openai`, pass `--model`, `--voice`, and set `OPENAI_API_KEY` or `--api-base-url` as needed.

Render the final mp4:

```bash
tradingagents-video-package render /absolute/path/to/video_package \
  --motion-style editorial \
  --burn-subtitles \
  --background-music-path /absolute/path/to/bgm.mp3
```

Supported motion styles are `editorial`, `presentation`, and `minimal`. The renderer also accepts `remotion` and `remotion-like` as aliases for the richer editorial motion preset.

The package renderer now supports two MoneyPrinterTurbo-style finishing steps directly in FFmpeg:

- optional background music mixing under the narration track
- hard-burned styled subtitles for platforms that ignore selectable subtitle tracks

It also supports a local materials layer for MoneyPrinterTurbo-style B-roll insertion. If you pass `--materials-dir`, the renderer scans that directory for local `mp4`, `mov`, `webm`, `png`, `jpg`, `jpeg`, and `webp` assets, auto-matches them to scene and shot names, and prefers them over HTML screenshots.

If you want a closer MoneyPrinterTurbo-style workflow, the renderer can also fetch remote stock footage explicitly on demand. This path is opt-in only through `--fetch-remote-materials`; it is never enabled by default, so offline and deterministic builds stay unchanged.

Supported providers today are `wikimedia`, `pexels`, and `pixabay`.

- `wikimedia` works without any provider API key and is now the default remote-material source.
- `pexels` and `pixabay` still require provider-specific API keys.

If Wikimedia starts returning HTTP 429 during a run, the fetcher now stops further Wikimedia download attempts for that run instead of hammering the provider repeatedly. Image downloads also prefer smaller thumbnail URLs when available.

Set one of these environment variables when using the keyed providers:

- `TRADINGAGENTS_VIDEO_PEXELS_API_KEY` or `PEXELS_API_KEY`
- `TRADINGAGENTS_VIDEO_PIXABAY_API_KEY` or `PIXABAY_API_KEY`

Comma-separated multi-key values are also supported through `TRADINGAGENTS_VIDEO_PEXELS_API_KEYS` and `TRADINGAGENTS_VIDEO_PIXABAY_API_KEYS`.

You remain responsible for checking each provider's current license and attribution requirements before publishing downloaded footage.

Best results come from deterministic names such as:

- `scene-01-shot-01.mp4`
- `scene-03.mp4`
- `market-report-trading-floor.mp4`
- `news-report-chip-factory.png`

If `--background-music-path` is omitted, the CLI and richer service workflow auto-detect common local files such as `assets/video/bgm.mp3` or `bgm.wav` when present.

Run the full pipeline in one command:

```bash
tradingagents-video-package build /absolute/path/to/report-zh.md \
  --service-base-url http://127.0.0.1:8020 \
  --shot-density detailed \
  --tts-provider edge \
  --materials-dir /absolute/path/to/local-broll \
  --fetch-remote-materials \
  --remote-material-provider wikimedia \
  --motion-style editorial \
  --burn-subtitles \
  --background-music-path /absolute/path/to/bgm.mp3
```

`build` also accepts a report bundle directory or `manifest.json` and will resolve the preferred report markdown from the bundle automatically.

If you already have a generated package, you can fetch remote materials at render time instead:

```bash
tradingagents-video-package render /absolute/path/to/video_package \
  --fetch-remote-materials \
  --remote-material-provider wikimedia \
  --remote-materials-per-shot 1
```

If you want higher-quality stock footage and already have credentials, add `pexels` or `pixabay` explicitly alongside or instead of `wikimedia`.

## One-Click Typewriter Video

If you want the older ORCL-style output instead of HTML screenshot motion scenes, use the dedicated one-click renderer.

This path is intentionally different from the shot-aware package renderer:

- input is only the original `report-zh.md` plus a background image such as `assets/video/bg.jpg`
- narration audio is synthesized automatically from the generated package narration
- scene audio is concatenated into one continuous track
- subtitle timing is converted into a typewriter-style text reveal
- frames are streamed directly into FFmpeg through `image2pipe`, so no frame JPEGs are written to disk
- all intermediate package and audio work is created in a temporary directory and cleaned up automatically

The repository ships a default one-click background at `assets/video/bg.jpg`, and the renderer auto-detects `assets/fonts/simhei.ttf` when `--font-path` is omitted.

Example:

```bash
tradingagents-video-package oneclick /absolute/path/to/report-zh.md /absolute/path/to/TradingAgents/assets/video/bg.jpg \
  --output-path /absolute/path/to/final-oneclick.mp4 \
  --tts-provider edge \
  --tts-voice zh-CN-XiaoxiaoNeural
```

Useful flags:

```bash
tradingagents-video-package oneclick /absolute/path/to/report-zh.md /absolute/path/to/TradingAgents/assets/video/bg.jpg \
  --tts-provider edge \
  --tts-voice zh-CN-YunxiNeural \
  --tts-rate '+6%' \
  --tts-pitch '-10Hz' \
  --font-path /absolute/path/to/TradingAgents/assets/fonts/simhei.ttf \
  --visible-line-count 10
```

The default video profile now uses the Yunxi finance voice preset: `edge` + `zh-CN-YunxiNeural` + `+6%` rate + `-10Hz` pitch. The first 3 seconds also show a compliance disclaimer overlay, and generated YouTube descriptions include a longer investment-risk disclaimer by default.

Authorize a local YouTube uploader token:

```bash
tradingagents-video-package youtube-auth \
  --client-secrets /safe/path/client_secret_<id>.json
```

If you created a Google OAuth client that explicitly supports device authorization, you can use the device flow instead of the localhost callback flow:

```bash
tradingagents-video-package youtube-auth \
  --client-secrets /safe/path/client_secret_<id>.json \
  --auth-flow device
```

Upload a rendered package using its generated `youtube-metadata.md`:

```bash
tradingagents-video-package youtube-upload \
  --package-dir /absolute/path/to/video_package \
  --client-secrets /safe/path/client_secret_<id>.json \
  --auth-flow device \
  --privacy-status private
```

Upload a standalone mp4 such as `tradingagents-video-package oneclick` output:

```bash
tradingagents-video-package youtube-upload \
  --video-path /absolute/path/to/final_oneclick_video.mp4 \
  --title "ORCL 深度分析：为什么当前更接近卖出而不是抄底" \
  --description-file /absolute/path/to/description.txt \
  --tag ORCL \
  --tag 美股 \
  --tag AI分析 \
  --client-secrets /safe/path/client_secret_<id>.json \
  --auth-flow device \
  --privacy-status private
```

By default the OAuth token is stored at `~/.config/tradingagents/youtube/oauth-token.json`. Override it with `--token-path` or `TRADINGAGENTS_YOUTUBE_TOKEN_PATH` if needed.

The uploader now normalizes YouTube descriptions before validation and upload. Problematic zero-width characters and arrow separators such as `->` are converted into plain text automatically, which avoids the `invalidDescription` rejection seen in some live channel configurations.

## Service End-To-End Command

For staging or operator validation, you can run the whole service-driven flow in one command: submit a live job, wait for completion, download the English and Chinese report variants, verify the HTML report URLs, try the richer shot-aware package render against the live Chinese HTML report, fall back to the older one-click render only when necessary, and optionally upload the result to YouTube.

Example:

```bash
tradingagents-video-package service-e2e IVN 2026-04-08 \
  --service-base-url http://127.0.0.1:8021 \
  --llm-provider minimax \
  --deep-think-llm MiniMax-M2.5 \
  --quick-think-llm MiniMax-M2.5 \
  --materials-dir /absolute/path/to/local-broll \
  --fetch-remote-materials \
  --remote-material-provider wikimedia \
  --burn-subtitles \
  --background-music-path /absolute/path/to/bgm.mp3 \
  --upload-youtube \
  --client-secrets /safe/path/client_secret_<id>.json \
  --privacy-status unlisted
```

Unless you override them, `service-e2e` now uses the same Yunxi finance preset for narration, hard-burns subtitles when the richer renderer is used, and keeps the intro disclaimer overlay enabled for one-click fallback output.

When `--fetch-remote-materials` is enabled, `service-e2e` also records the remote-material manifest path and the downloaded asset count in its terminal output and `summary.json`.

The command writes a self-contained output directory under `runtime_reports/e2e/<request-id>/` by default, including:

- `job-request.json`
- `job-result.json`
- `report.md`
- `report.html`
- `report-zh.md`
- `report-zh.html`
- `youtube-description.txt`
- final rendered mp4
- optional rich video package directory when the package renderer succeeds
- `summary.json`

If service-side report translation is enabled, requesting the Chinese report variant now also lazily recreates `report-zh.md` when the translated artifact is missing, so the E2E command does not rely on only the first terminal-job translation attempt.

## OAuth Troubleshooting

If Google shows `错误 403：access_denied` together with a notice that the app is still in testing, the fix is outside this repository:

1. Open Google Cloud Console for the OAuth project that owns the client ID.
2. Go to Google Auth Platform or OAuth consent screen.
3. If the app publishing status is Testing, add the exact Google account email you want to use under Test users.
4. Wait a minute, then run `youtube-auth` again.
5. If you do not control that OAuth project, create your own Desktop OAuth client and use that client-secrets JSON instead.

Publishing the app to Production also removes the test-user allowlist requirement, but that usually requires completing Google's verification flow for the scopes and branding in use.

## Recommended Production Flow

1. Generate the video package from the final TradingAgents report.
2. Capture shot-aware screenshots from the live HTML report page or from `report-view.html`.
3. Render the Chinese narration with Edge, gTTS, OpenAI, or use the silent provider for dry runs.
4. Compose the final mp4 with the built-in dynamic FFmpeg backend.
5. If you have local B-roll, charts, screenshots, or brand footage, put them in a materials directory and pass `--materials-dir`; exact `scene-XX-shot-YY.*` names take priority over keyword matches.
6. If needed, import the resulting PNG, WAV, SRT, and mp4 assets into CapCut, Premiere, or DaVinci for polishing.
7. Upload with `tradingagents-video-package youtube-upload`, reusing the generated YouTube metadata when available.

## Why This Is Structured As A Package

The output package is the stable integration layer between research generation and final video rendering.

This keeps the system flexible:

- manual editing remains easy
- different TTS providers can be swapped later
- FFmpeg can already deliver Remotion-like motion templates while preserving a stable manifest contract
- future service-side rendering jobs can reuse the same intermediate assets

## Next Automation Steps

The current implementation already supports final mp4 rendering through FFmpeg with shot-aware motion planning. Reasonable next steps are:

1. Add more HTML focus heuristics for charts, tables, and callout cards.
2. Add a TTS adapter layer for Azure Speech or ElevenLabs.
3. Add a dedicated Remotion backend if design requirements exceed FFmpeg templates.
4. Add a service endpoint for asynchronous video-package generation and later mp4 rendering.

## Relevant Source Files

- `tradingagents/video/generator.py`
- `tradingagents/video/capture.py`
- `tradingagents/video/tts.py`
- `tradingagents/video/render.py`
- `tradingagents/video/cli.py`
- `tradingagents/service/app.py`
- `tradingagents/service/report_artifacts.py`