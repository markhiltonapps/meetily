<div align="center">

# NEATO_REWIND

**★ The future is neato ★**

Record your meetings. Transcribe them on your device. Get the summary.

By [Neato Ventures](https://www.neatoventures.com) · Houston, Texas

</div>

---

## What it does

Neato_Rewind is a desktop app for Windows, macOS and Linux that records meetings, transcribes them locally and writes AI summaries.

- **Records any call.** Google Meet, Zoom, Teams, or a room with a microphone. Microphone and system audio are mixed into one recording.
- **Transcribes on your machine.** Whisper or Parakeet models run locally, with GPU acceleration where available.
- **Summarises with the model you choose.** Built-in local models, Ollama, or a cloud provider (OpenAI, Anthropic, Groq, OpenRouter, or any OpenAI-compatible endpoint).
- **Keeps your data local.** Recordings, transcripts and summaries are stored on your device.
- **Imports audio files.** Transcribe and summarise recordings made elsewhere.

## Install

Download the installer for your platform from the [latest release](https://github.com/markhiltonapps/meetily/releases/latest):

| Platform | File |
| --- | --- |
| Windows | `.exe` (NSIS) or `.msi` |
| macOS (Apple Silicon) | `.dmg` |
| Linux | `.deb` or `.AppImage` |

On first launch the app walks you through microphone and system-audio permissions and downloads the transcription model.

## Build from source

The app lives in `frontend/`: a Next.js UI with a Rust/Tauri core. See [docs/BUILDING.md](docs/BUILDING.md) for prerequisites, the one-time `llama-helper` sidecar setup, and GPU options.

```bash
cd frontend
pnpm install --frozen-lockfile
pnpm run tauri:dev     # run the desktop app
pnpm run tauri:build   # build installers
```

## Rebrand or white-label

Product identity lives in a few files. Change them together:

| What | Where |
| --- | --- |
| Name, company, website, support email, privacy URL shown in the UI | `frontend/src/lib/brand.ts` |
| Name in notifications, tray, audio devices, data folders, user agent | `frontend/src-tauri/src/branding.rs` |
| Installer name, bundle identifier, window title, publisher, copyright, update URL | `frontend/src-tauri/tauri.conf.json` |
| Colours and fonts | `frontend/tailwind.config.js`, `frontend/src/app/globals.css`, `frontend/src/app/layout.tsx` |
| App icons | One 1024×1024 PNG → `cd frontend && ./scripts/regenerate-icons.sh your-icon.png` |

The bundle identifier (`com.neatoventures.rewind`) decides where user data is stored. Set it before your first public release: changing it later moves every user to a new, empty data folder.

## Release setup

- **Test builds.** In GitHub, open **Actions**, pick **Build and Test - Windows** (or macOS / Linux), click **Run workflow** and download the installer from the run's **Artifacts**. Without a `TAURI_SIGNING_PRIVATE_KEY` secret the workflows build test installers with no update files (`frontend/src-tauri/tauri.no-updater.conf.json`). Test builds are unsigned, so Windows SmartScreen and macOS Gatekeeper warn on first launch.
- **Auto-updates.** The app checks `https://github.com/markhiltonapps/meetily/releases/latest/download/latest.json`. Generate your own signing key with `pnpm tauri signer generate`, put the public key in `plugins.updater.pubkey` in `tauri.conf.json`, and set `TAURI_SIGNING_PRIVATE_KEY` when building. Until you do, update checks fail safely and installers will not update.
- **Code signing.** Configure Apple and Windows signing for your company before distributing installers.
- **Usage analytics (optional).** Off unless the build sets `NEATO_REWIND_POSTHOG_KEY` to your own PostHog project key. Users can still turn it off in the app.

## License

Neato_Rewind is a modified version of [Meetily](https://github.com/Zackriya-Solutions/meetily), copyright (c) 2024 Zackriya Solutions, released under the MIT License. Modifications are copyright (c) 2026 Neato Ventures. See [LICENSE.md](LICENSE.md). The MIT notice is also shown in the app under **About → Open-source notices**.
