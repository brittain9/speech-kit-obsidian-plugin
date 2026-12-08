# Dictation, meetings, and saved recordings

Speech Kit supports both live streaming dictation and batch dictation inside Obsidian, as well as meeting capture with system audio, speaker labels, and optional microphone recording files.

## Live vs. batch dictation

- **Live dictation (streaming):** Words appear and revise in place while you speak, then settle as Markdown at your cursor. Use **Moonshine**, **NVIDIA Nemotron**, or **Parakeet Unified** for live streaming. NVIDIA streaming models run on CPU; speed and latency depend on your computer.
- **Batch dictation:** Speech is transcribed after pauses or at the end of a phrase, which is useful when final wording, punctuation, or timing accuracy matters most. Use **Whisper**, **Cohere Transcribe 2**, or **Qwen3 ASR**.

Manage installed models and switch active models under **Settings -> Speech Kit -> Manage models**.

To start or stop dictation while another app has focus, enable global shortcuts and the menu-bar or tray control under **Settings -> Speech Kit -> Capture -> Desktop integration**. See [desktop dictation controls](desktop-controls.md) for setup and platform details.

## Meetings, system audio, and speaker labels

- **System audio:** Enable **Include system audio** in **Settings -> Speech Kit -> Capture** to capture both your microphone and computer output during meetings or calls. Supported on macOS 14.2+, Windows, and Linux (PulseAudio or PipeWire).
- **Speaker labels and timestamps:** Batch speech models support optional timestamps and estimated speaker labels that you can review and edit in the note after transcription. Choose **Whisper** when you need word-level timing; **Cohere Transcribe 2** provides utterance-level timestamps.

## Save microphone recording

To keep your microphone audio after a dictation session, enable **Save microphone recording** in Speech Kit settings.

- **Default:** Off by default. Saved recordings capture microphone audio only and do not include system audio.
- **Normal completion:** When you stop dictation, Speech Kit saves the recording in Obsidian's attachment location and inserts an audio player into the note.
- **Cancellation:** Cancelling dictation discards the unfinished recording.
- **Error or backlog stop:** Speech Kit still saves the completed recording if the sidecar stops the session because of an error or backlog.
- **Fallback behavior:** If the audio player cannot be inserted into the note, Speech Kit keeps the saved recording and shows its link. If the recording itself cannot be completed, Speech Kit removes the incomplete file and displays a warning.

## Customizing dictation controls

To choose whether the dictation button appears in the ribbon, status bar, both, or commands/hotkeys only, open **Settings -> Speech Kit -> Advanced -> Customize tools**. See [hide optional tools](optional-features.md).
