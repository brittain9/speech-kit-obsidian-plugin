<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/brittain9/speech-kit-obsidian-plugin/main/docs/media/hero-dark.png">
  <img src="https://raw.githubusercontent.com/brittain9/speech-kit-obsidian-plugin/main/docs/media/hero-light.png" alt="Speech Kit - Local-first speech and language toolkit for Obsidian" width="100%">
</picture>

**Local-first speech and language tools for Obsidian.** Dictate live into Markdown, capture meetings, transcribe audio and video files, import YouTube captions, translate notes, and listen to them read aloud using on-device models - with no account, subscription, or required cloud service.

[Install from Obsidian Community Plugins](https://obsidian.md/plugins?id=local-dictation) · [What it does](#what-it-does) · [Quick start](#quick-start) · [Models & languages](#models-and-languages) · [Platforms](#platforms-and-hardware) · [Guides](#guides)

---

## What it does

### Bring voice and media into your notes

- **Live dictation:** Streaming speech appears and revises in place as you speak, landing as Markdown at your cursor. Batch models are also available when final accuracy or timing matters most.
- **Dictate from any app:** Optional [desktop dictation controls](https://github.com/brittain9/speech-kit-obsidian-plugin/blob/main/docs/guides/desktop-controls.md) let you start and stop dictation with a global shortcut or native menu-bar/tray control while another app has focus.
- **Meetings and system audio:** Capture your microphone and system audio together with optional speaker labels, timestamps, and saved audio recordings attached to the note.
- **Local audio and video files:** Drop in MP3, WAV, M4A, FLAC, MP4, MOV, MKV, WebM, and other media files to transcribe their audio locally.
- **YouTube captions:** Paste a YouTube link to bring available captions into your note with optional linked timestamps - no video download or speech model required.

### Translate and listen

- **Local translation:** Translate a selection or an entire note on-device using Firefox Translations (96 English-anchored directions) or Tencent HY-MT 2 (direct translation across 38 languages). Preview the result before replacing, inserting, or copying it.
- **Read aloud:** Listen to any note with natural local voices, with built-in voice, speed, and playback controls inside Obsidian.

### Refine and customize

- **Optional AI presets:** Clean up, summarize, restructure, or extract action items from transcripts and notes using 16 customizable presets, powered by local Ollama or a remote provider you choose.
- **Use only what you need:** Download only the models for the features you want, and [hide optional tools](https://github.com/brittain9/speech-kit-obsidian-plugin/blob/main/docs/guides/optional-features.md) (translation, read aloud, or AI) at any time while keeping their settings intact.

<p align="center">
  <img src="https://raw.githubusercontent.com/brittain9/speech-kit-obsidian-plugin/main/docs/media/speech-kit-translation-demo.gif" alt="Speech Kit workflow demo showing transcription, local translation, and AI refinement inside an Obsidian note" width="560">
  <br>
  <sub>Transcription, local translation, and optional AI refinement working together inside a single note.</sub>
</p>

## Quick start

1. Install **Speech Kit** from [Obsidian Community Plugins](https://obsidian.md/plugins?id=local-dictation).
2. Follow the setup wizard to install the native engine and your first speech model.
3. Click **Try dictation now**, or run any command from the ribbon, status bar, command palette, or a hotkey.

Once models are downloaded, dictation, local file transcription, translation, and read aloud work offline with no account, API key, or usage credits. YouTube caption import requires an internet connection. Optional AI tools are configured separately under **Settings -> Speech Kit -> LLM features** (see [provider setup](https://github.com/brittain9/speech-kit-obsidian-plugin/blob/main/docs/guides/media-transcription.md#configure-an-ai-provider)).

## Models and languages

Install and remove models in **Settings -> Speech Kit -> Manage models**. Each model lists its download size, language coverage, and license before installation.

| Workflow                              | Model families                                   |
| ------------------------------------- | ------------------------------------------------ |
| English live dictation                | Moonshine, English Nemotron, or Parakeet Unified |
| Multilingual live dictation           | Nemotron 3.5 ASR                                 |
| File transcription or batch dictation | Whisper, Cohere Transcribe 2, or Qwen3 ASR       |
| Local voices (read aloud)             | Pocket TTS or Supertonic 3                       |
| Local translation                     | Firefox Translations or Tencent HY-MT 2          |

### Language support

Each feature uses its own model family, so language coverage is tracked per feature:

| Language                                                               | Transcription | Live dictation | Read aloud | Translation | Interface |
| ---------------------------------------------------------------------- | :-----------: | :------------: | :--------: | :---------: | :-------: |
| English, Spanish, German, French, Portuguese, Italian, Dutch, Japanese |      Yes      |      Yes       |    Yes     |     Yes     |    Yes    |
| Croatian                                                               |      Yes      |      Yes       |    Yes     |      -      |    Yes    |
| Serbian                                                                |      Yes      |       -        |     -      |      -      |     -     |
| Arabic, Chinese, Greek, Korean, Polish, Vietnamese                     |      Yes      |       -        |     -      |     Yes     |     -     |

Whisper, Cohere Transcribe 2, and Qwen3 ASR each cover different subsets of the transcription languages above. Tencent HY-MT 2 also supports all-to-all translation across 38 languages, including languages outside this table. Check **Manage models** for exact per-model language lists.

## Platforms and hardware

Speech Kit supports desktop Obsidian on macOS, Windows, and Linux. Mobile Obsidian is not supported.

| Platform | Architecture                                              | Acceleration                       | System audio           |
| -------- | --------------------------------------------------------- | ---------------------------------- | ---------------------- |
| macOS    | Apple silicon                                             | Model-dependent Metal              | macOS 14.2 or later    |
| Windows  | x86-64 (AVX2 required), ARM64 (Snapdragon 8cx or newer)   | Optional NVIDIA CUDA (x86-64 only) | Supported              |
| Linux    | x86-64 (AVX2 required), ARM64 glibc (ARMv8.2+, e.g. Pi 5) | Optional NVIDIA CUDA (x86-64 only) | PulseAudio or PipeWire |

All model families run on CPU. Apple silicon builds include Metal support and x86-64 Windows/Linux builds offer an optional NVIDIA CUDA engine for Whisper, Qwen3 ASR, and Tencent HY-MT 2; ONNX speech/voice models and Firefox Translations run on CPU. See [model and hardware support](https://github.com/brittain9/speech-kit-obsidian-plugin/blob/main/docs/guides/model-hardware-support.md) for the full family-by-platform matrix, sizing notes, and GPU details.

## Local-first and private by default

- **Your audio never leaves your machine.** Live dictation, meeting capture, local file transcription, translation, and read aloud all run on-device once models are installed.
- **No accounts or subscriptions.** Core features require no login, API key, or metered credits.
- **Explicit, optional AI.** Use a local Ollama model or a remote provider you configure. Text is sent to a remote provider only when you explicitly invoke one; audio is never uploaded.
- **Transparent and open source.** Model downloads are explicit, licenses are shown before install and documented in [THIRD_PARTY_NOTICES.md](https://github.com/brittain9/speech-kit-obsidian-plugin/blob/main/THIRD_PARTY_NOTICES.md), and the plugin is MIT-licensed.

## Guides

- [Dictation, meetings, and saved recordings](https://github.com/brittain9/speech-kit-obsidian-plugin/blob/main/docs/guides/dictation.md) - live vs. batch dictation, system audio, speaker labels, and microphone recording behavior
- [Desktop dictation controls](https://github.com/brittain9/speech-kit-obsidian-plugin/blob/main/docs/guides/desktop-controls.md) - global shortcuts and menu-bar/tray controls across macOS, Windows, and Linux
- [Local files, YouTube captions, and AI presets](https://github.com/brittain9/speech-kit-obsidian-plugin/blob/main/docs/guides/media-transcription.md) - media formats, caption import, provider setup, and [default prompts](https://github.com/brittain9/speech-kit-obsidian-plugin/blob/main/docs/guides/ai-preset-prompts.md)
- [Hide optional tools](https://github.com/brittain9/speech-kit-obsidian-plugin/blob/main/docs/guides/optional-features.md) - turn off translation, read aloud, or AI and choose ribbon/status-bar controls
- [Models, hardware, and acceleration](https://github.com/brittain9/speech-kit-obsidian-plugin/blob/main/docs/guides/model-hardware-support.md) - full family-by-platform matrix, sizing, and GPU boundaries
- [Linux setup](https://github.com/brittain9/speech-kit-obsidian-plugin/blob/main/docs/guides/linux-support.md) and [NVIDIA CUDA setup](https://github.com/brittain9/speech-kit-obsidian-plugin/blob/main/docs/guides/cuda-setup.md)

## Support development

If Speech Kit is useful to you, consider supporting development:

<a href="https://buymeacoffee.com/alexbrittaq"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" width="217"></a>

## Development and project links

Speech Kit pairs a TypeScript Obsidian plugin with a Rust native sidecar. See [CONTRIBUTING.md](https://github.com/brittain9/speech-kit-obsidian-plugin/blob/main/CONTRIBUTING.md) for architecture, build setup, and development workflow.

[Community Plugin](https://obsidian.md/plugins?id=local-dictation) · [Latest release](https://github.com/brittain9/speech-kit-obsidian-plugin/releases/latest) · [Issues](https://github.com/brittain9/speech-kit-obsidian-plugin/issues) · [License](https://github.com/brittain9/speech-kit-obsidian-plugin/blob/main/LICENSE)
