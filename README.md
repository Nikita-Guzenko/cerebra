# Cerebra

**Cerebra** is a standalone, web-first AI workspace, terminal, and agent command center with an **integrated ElevenLabs Voice Agent Mode** and a 1-click in-browser Setup Wizard.

Run it on **any Linux server, VPS, macOS, Windows/WSL, or Docker host** — open it in your desktop or mobile browser, paste your ElevenLabs API key, pick a voice & language (`EN` / `RU`), and start talking to your workspace in seconds.

---

## Key Features

- **Web-First Command Center**: Manage live terminals, coding agents, diffs, markdown previews, and workspace tabs from any browser or phone.
- **Integrated ElevenLabs Voice Agent Mode**:
  - Built directly into Cerebra's backend and UI — no separate sidecar daemon required.
  - **Dead-Simple In-Browser Setup Wizard**:
    1. Paste your ElevenLabs API key (stored locally on your machine with `0600` permissions).
    2. Pick your preferred voice (fetched live from ElevenLabs or curated defaults) and primary language (**EN** / **RU**, with automatic bilingual switching).
    3. Click **Create & Launch Voice Agent** — Cerebra creates your personal ElevenLabs Conversational AI agent via the ElevenLabs API, wires the workspace tools (`get_fleet_brief`, `read_tab`, `ask_hq`), and lets you talk immediately.
  - Reconfigure, switch voices/languages, or reset your agent anytime from the voice banner or **Settings -> Voice**.
- **Runs Anywhere**: Single `docker compose up -d`, 1-command `curl` installer, or standard `bun install && bun run build && bun run server`.

---

## Quickstart

### Option 1: Docker Compose (Recommended for VPS & Servers)

```bash
git clone https://github.com/Nikita-Guzenko/cerebra.git
cd cerebra
docker compose up -d
```

Open `http://127.0.0.1:7317` in your browser.

> **Remote VPS / Microphone Note:** Browsers require a secure context (`https://` or `http://127.0.0.1`) for microphone access (`getUserMedia`). When running on a remote VPS, either put Cerebra behind an HTTPS reverse proxy (Caddy/Nginx/Tailscale Serve) with `OVIS_TOKEN` set, or forward the port over SSH:
> ```bash
> ssh -L 7317:127.0.0.1:7317 user@your-vps
> ```
> Then open `http://127.0.0.1:7317` locally.

Data and voice configuration are persisted in the `cerebra-data` volume (`/data`).

---

### Option 2: 1-Command Install (Linux / macOS / WSL)

```bash
curl -fsSL https://raw.githubusercontent.com/Nikita-Guzenko/cerebra/main/install.sh | bash
```

Then start Cerebra:

```bash
cd ~/.cerebra && bun run server
```

Open `http://127.0.0.1:7317` in your browser.

---

### Option 3: Manual Run with Bun

Prerequisites: [Bun](https://bun.sh) `>= 1.2` and `git`.

```bash
git clone https://github.com/Nikita-Guzenko/cerebra.git
cd cerebra
bun install
bun run build
bun run server
```

For local development with hot reload:

```bash
bun run dev
```

---

## Voice Agent Setup Wizard

1. Open Cerebra in your browser (`http://127.0.0.1:7317`).
2. Click the **Phone / Voice** button in the top bar (or open **Settings -> Voice -> Open Voice Setup Wizard**).
3. Paste your [ElevenLabs API Key](https://elevenlabs.io/app/settings/api-keys) and optionally click **Test Key** to load your account voices.
4. Select a **Voice** and **Primary Language** (`EN · English` or `RU · Русский`).
5. Click **Create & Launch Voice Agent** — Cerebra provisions the agent in your ElevenLabs account, saves the `agent_id` locally (`0600`), and starts your live voice session immediately.

---

## Configuration

All configuration is optional when using the in-browser Setup Wizard. You can copy `.env.example` to `.env` or pass environment variables:

| Variable | Default | Description |
|---|---|---|
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Docker, mapped to `127.0.0.1` by default) |
| `PORT` | `7317` | HTTP & WebSocket server port |
| `OVIS_STATE_DIR` | `~/.config/herdr` | Persistent state & `elevenlabs-voice.json` directory |
| `OVIS_TOKEN` | *(optional)* | Access token required when exposing beyond localhost |
| `ELEVENLABS_API_KEY` | *(optional)* | Pre-seed ElevenLabs API key via environment |
| `ELEVENLABS_AGENT_ID` | *(optional)* | Pre-seed an existing ElevenLabs Conversational AI `agent_id` |

---

## Architecture

```text
Browser (React + Vite + @elevenlabs/client)
  ├── VoiceSetupWizard (API key, voice picker, EN/RU, 1-click create)
  ├── CallAgent (live voice banner, mute, interrupt, engine switch)
  └── Workspace UI (terminals, diffs, files, agent panes)
        │
        ▼ HTTP / WebSocket (same origin)
Cerebra Server (Bun — server/index.ts)
  ├── /api/eleven-hq/status      (config status, never returns raw key)
  ├── /api/eleven-hq/test-key    (validates ElevenLabs API key)
  ├── /api/eleven-hq/voices      (live ElevenLabs voices + curated defaults)
  ├── /api/eleven-hq/setup       (auto-creates tools + agent via ElevenLabs API)
  ├── /api/eleven-hq/signed-url  (mints short-lived ConvAI signed URL)
  ├── /api/eleven-hq/fleet-brief (live workspace & pane summary)
  ├── /api/eleven-hq/read-tab    (reads recent pane conversation/output)
  └── /api/eleven-hq/ask-hq      (sends instruction to active workspace pane)
```

---

## License & Attribution

Cerebra is a clean, standalone open-source fork of [Ovis](https://github.com/devswha/ovis) (MIT License, `Copyright (c) 2026 devswha`), preserving the Cerebra brand mark and integrating ElevenLabs Voice Agent Mode.

See [LICENSE](./LICENSE) and [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) for full license details.
