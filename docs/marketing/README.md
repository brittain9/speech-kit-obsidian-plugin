# Product marketing copy

This document is the source of truth for Speech Kit's positioning and externally managed listing copy.

## Brand

**Speech Kit** (two words, both capitalized). The plugin ID remains `local-dictation` permanently for upgrade compatibility.

## Messaging core

- **Category:** Local-first speech and language tools for Obsidian.
- **Product arc:** Bring voice and media into your notes -> translate and listen -> refine and customize on your terms.
- **Voice:** Direct and utilitarian. Plainspoken toolmaker tone, zero hype, no cheesy taglines, and no em-dashes (use regular dashes, commas, periods, or colons instead).
- **Differentiator:** Bring speech and media into Markdown, translate notes, and listen back with local voices in one plugin on your own hardware - install only the models you want, and hide any tool you do not use.
- **Local-first framing:** Lead with local-first ownership and concrete capabilities. Local execution, offline reliability, and privacy are core to how the plugin works.

### Vocabulary

- Prefer concrete capability words (dictation, meetings, transcription, YouTube captions, translation, read aloud, speaker labels) over "AI".
- "LLM" and "AI presets" are acceptable when referring specifically to the optional text-refinement tools.
- Never name-drop specific competitor products in published copy.

## Landing copy vs. reference docs

Keep front-facing landing copy clean and evergreen by maintaining a strict boundary with reference guides:

- **Landing copy (`README.md`, Obsidian short/long descriptions, GitHub About):** Capabilities, workflow overview, quick start, high-level model/language/platform tables, privacy model, and links to guides. Do not add single-model download-size paragraphs, internal source-vs-release caveats, or failure-recovery edge-case specs here.
- **Reference docs (`docs/guides/`):** Full model-by-platform acceleration matrix (`model-hardware-support.md`), per-model sizing and validation notes, recording-save edge cases (`dictation.md`), desktop controls (`desktop-controls.md`), media transcription (`media-transcription.md`), Linux/CUDA setup, and optional tool toggles (`optional-features.md`).

When adding a new feature or model, update the relevant guide in `docs/guides/` first, then update `README.md` only if a top-level capability, language, or platform row changes.

## Repository-managed copy

### README

The root [README](../../README.md) is the GitHub landing page and Obsidian Community Plugins Overview tab. Keep guide and repo links as full GitHub URLs so they open cleanly inside Obsidian's Community Plugins browser.

### Manifest and package description

`manifest.json` is the source for the plugin description. Keep `package.json.description` identical.

```text
Local-first speech and language toolkit. Dictate live, transcribe meetings and audio/video files, import YouTube captions, translate text, and read notes aloud on-device.
```

This copy intentionally omits "Obsidian" because the Community Plugins validator rejects descriptions that repeat the host application's name.

## GitHub About

Repository: [brittain9/speech-kit-obsidian-plugin](https://github.com/brittain9/speech-kit-obsidian-plugin)

### Description

```text
Local-first speech and language toolkit for Obsidian. Dictate live, transcribe meetings and audio/video files, import YouTube captions, translate text, and read notes aloud on-device.
```

### Website

```text
https://obsidian.md/plugins?id=local-dictation
```

### Topics

- `obsidian-plugin`
- `local-first`
- `dictation`
- `speech-to-text`
- `speech-recognition`
- `transcription`
- `audio-transcription`
- `meeting-notes`
- `youtube`
- `machine-translation`
- `text-to-speech`
- `read-aloud`
- `whisper`
- `offline`
- `llm`
- `writing`

## Obsidian listing

Listing: [Speech Kit](https://obsidian.md/plugins?id=local-dictation) (keeps the original `local-dictation` plugin ID).

The Overview tab is populated from the root README. The short description and long About description are managed separately and must be updated manually.

### Short description

Use the same copy as `manifest.json.description`:

```text
Local-first speech and language toolkit. Dictate live, transcribe meetings and audio/video files, import YouTube captions, translate text, and read notes aloud on-device.
```

### Long description

*(Obsidian caps this field at 1,000 characters.)*

```text
Speech Kit is a local-first speech and language toolkit built into your vault. Bring voice and media into Markdown, translate notes, listen with local voices, and optionally refine transcripts with AI - all on your own hardware.

Voice and media into notes: Dictate live into Markdown, or dictate from any app with a global shortcut and menu-bar or tray control. Capture meetings from mic and system audio with optional speaker labels, timestamps, and saved recordings. Transcribe local audio/video files offline, or import YouTube captions with linked timestamps.

Translate and listen: Translate selections or full notes on-device with Firefox Translations or Tencent HY-MT 2, with a preview before applying. Read notes aloud with natural local voices and playback controls.

Refine and customize: Run editable AI presets with Ollama or a remote provider (audio is never uploaded). Install only the models you need, hide unused tools, and work offline with no account or API key.
```

## Update checklist

When the product positioning or top-level capabilities change:

1. Update the root `README.md` (and any affected reference guides under `docs/guides/`).
2. Update `manifest.json.description` and mirror it to `package.json.description`.
3. Update the GitHub About description, website, and topics.
4. Manually update the Obsidian short description.
5. Manually update the Obsidian long About description.
6. Verify the rendered GitHub repository and Obsidian Community Plugins listing.

## Future visual work

The README has matching light and dark hero banners plus a workflow demo GIF. Additional screenshots and GIFs remain deferred so they never block copy updates. Target shot list:

1. GIF: live dictation with streaming text revising in place
2. GIF: read aloud with playback controls
3. Screenshot: desktop dictation menu-bar popover
4. Screenshot: model browser / catalog
5. Screenshot: settings surface
