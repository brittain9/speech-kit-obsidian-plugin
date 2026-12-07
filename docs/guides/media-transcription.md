# Transcribe files and YouTube videos

Speech Kit has two commands for adding a transcript to the active Obsidian note. Open either command from the command palette or assign it a hotkey in Obsidian settings.

## Audio or video file

1. Install a compatible batch speech model. If the **Media decoder** is missing, the file dialog offers **Install decoder**; you can also install it from **Settings → Speech Kit → Advanced**. This is a one-time download.
2. Run **Speech Kit: Transcribe local audio file**. Drop an audio or video file into the dialog, or choose **Browse files**.
3. Open **Transcript options** if you want to change the language, batch model, timestamps, speaker labels, or paragraph formatting for this job. These choices do not change your saved dictation settings.
4. Optionally choose an AI preset, then select **Get transcript**. The complete transcript is added to the active note after processing finishes.

The decoder reads the audio track from common containers such as MP3, WAV, M4A, FLAC, Ogg, MP4, MOV, MKV, and WebM. Support depends on the codec inside the file. A missing audio track, unsupported codec, or damaged file produces an error without inserting an incomplete result. Decoded audio is streamed to the local speech engine rather than loaded in full into Obsidian memory. Long recordings can take a while; the dialog shows progress and allows cancellation. If a partial transcript is recoverable, the dialog offers explicit copy and insert actions marked as incomplete.

In **Transcript options**, choose **Auto detect** or a language supported by the installed model. Cohere Transcribe 2 and Nano cover Arabic, Chinese, Dutch, English, French, German, Greek, Italian, Japanese, Korean, Polish, Portuguese, Spanish, and Vietnamese. They run offline after installation and use Speech Kit’s utterance timestamps. Choose Whisper when you need word-level timing.

## YouTube captions

1. Run **Speech Kit: Transcribe YouTube video** and paste a link to a single video.
2. Choose **Original language** or a specific available caption language. Enable **Linked timestamps** if you want passage links back to the video; you can also choose roughly how often passages begin.
3. Optionally choose an AI preset, then select **Get transcript**.

Speech Kit retrieves the video's existing creator captions when available, otherwise its automatic captions. It does not translate captions into an unavailable language. The complete caption result is formatted and inserted once. This command needs an internet connection, but it does not download video or audio, run a speech model, or require the media decoder. If captions are missing, restricted, or cannot be read, the note is left unchanged.

You can import captions while microphone dictation is listening or finishing. Captions are appended at the end of the original note during dictation; later speech stays in its own dictation region before the caption block. When dictation is idle, the normal insertion setting applies. Caption import does not take the speech engine away from dictation, so you can stop or restart dictation while captions load. Another media job must finish or be cancelled before starting a second import.

Caption retrieval has no automatic audio fallback. To transcribe a local audio or video file instead, finish dictation and let accepted speech drain first; file transcription uses the speech engine and cannot overlap that work.

## AI presets and note safety

Choose **Transcript only** to add the raw transcript without AI processing. If you choose a preset, Speech Kit applies that preset to the complete transcript after insertion. A local AI provider keeps transcript text on your computer; a remote provider receives transcript text. The audio or video file itself is never sent to an AI provider. If AI processing fails, the raw transcript remains in the note.

Close either dialog to continue the job in the background, including the AI step. Reopen the command to see the active job and its current phase. Use the explicit cancellation control to stop processing; closing the dialog does not cancel it. Completion feedback reports AI failures with a specific reason and next step. Unloading Speech Kit stops active work.

Both commands check that the intended note is still a safe insertion target before writing. If you navigate to another note while waiting, the result stays associated with the original target.

## Configure an AI provider

1. Open **Settings → Speech Kit** and enable **LLM features**.
2. Under **Provider and model**, choose a provider and configure its model. For Ollama, start Ollama and select an installed chat model. If the provider requires an API key, select it from Obsidian's secure storage. Use the refresh or connection-test controls when needed.
3. Choose an AI preset in the file or YouTube dialog. Choose **Transcript only** to skip AI. **Transform new dictation** can stay off while you process media transcripts.

To edit presets, use the settings button beside **Active preset**. The sidebar also offers the everyday transform controls and a shortcut to Settings.

A local provider keeps transcript text on your computer. A remote provider receives transcript text and any enabled context. Audio and video files are never sent to the AI provider.

## Customize the starting presets

Speech Kit ships 16 starting presets. Every preset can be edited, duplicated, or deleted from **Manage presets**, including the shipped ones. Edits and deletions persist across reloads. **Restore transform defaults** resets edited starting presets and restores deleted ones while preserving custom presets and configured models. Deleting every preset turns AI transformation off.

See [the complete preset settings and prompts](ai-preset-prompts.md) for placement defaults, timing, and prompt behavior.

Speech Kit temporarily pins the target tab during file transcription. You can disable **Temporarily pin the target note** in **Settings → Speech Kit → Transcript output**. The preference applies to the next session. It does not change pins you set yourself. Keep the target tab open until transcription finishes.
