<div align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="84" height="84" alt="EcoCore Design Studio logo" />
  <h1>EcoCore Design Studio</h1>
  <p>A unified desktop &amp; web design studio combining vector graphics, Auto Layout, keyframe motion, interactive flow logic, live code generation, and multi-provider AI assistance.</p>
</div>

## Highlights

- **Design Canvas** — Vector editing, boolean operations, frames, styles, components, and a Flexbox/Grid-grade Auto Layout engine.
- **EcoMotion** — Keyframe timeline, easing curves, spring presets, hover/press/auto triggers, and live canvas playback.
- **EcoFlow** — Node-based interactive logic, state bindings, conditionals, and API fetch actions connected directly to design layers.
- **EcoCode** — Bidirectional code generation and live synchronization between design layers and clean frontend markup.
- **EcoBot** — Multi-provider AI assistant supporting Google Gemini, OpenAI, Anthropic, OpenRouter, DeepSeek, Groq, custom OpenAI-compatible endpoints, and direct local models (Ollama / LM Studio).
- **Desktop Ready (Tauri v2)** — Native Windows file I/O, autosave recovery, NSIS installer packaging, and automated GitHub Actions release builds.

## Repository Layout

```text
.
├── .github/workflows/
│   └── release-windows.yml   # Automated Windows NSIS beta build & optional signing
├── docs/
│   ├── ARCHITECTURE.md       # Technical architecture overview
│   └── WINDOWS-RELEASE.md    # Installer, API proxy & updater guide
├── public/
│   └── favicon.png           # App favicon
├── scripts/                  # QA checks & Windows Tauri smoke tests
├── src/
│   ├── engine/               # Pure canvas, Auto Layout, EcoMotion, EcoFlow, codegen & agent engines
│   └── ui/                   # React 19 UI shell, panels, inspectors & EcoBot HUD
├── src-tauri/                # Tauri v2 desktop shell, native file bridge, icons & NSIS config
├── index.html
├── package.json
├── server.ts                 # Express dev server & optional /api/ecobot/* proxy
└── vite.config.ts
```

## Quick Start

### Prerequisites

- **Node.js** 20+ (22 recommended)
- **Rust** stable toolchain *(only required for local Tauri desktop builds)*

### Web Development

```bash
npm install
npm run dev
```

The app runs on `http://localhost:3000`.

### Checks & Tests

```bash
npm run typecheck   # TypeScript type check
npm run test        # Vitest unit & contract suites
npm run build       # Production Vite bundle -> dist/
```

### Desktop Beta Build (Windows NSIS)

A ready-to-run workflow is included at `.github/workflows/release-windows.yml`.
Push to GitHub and either trigger **Actions → Release Windows → Run workflow** or push a version tag such as `v0.1.0-beta.1` to produce the Windows `.exe` NSIS installer.

For optional proxy configuration (`VITE_ECOBOT_API_BASE`) and auto-updater signing keys, see [`docs/WINDOWS-RELEASE.md`](docs/WINDOWS-RELEASE.md).

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Core layers, engines, and desktop shell overview.
- [`docs/WINDOWS-RELEASE.md`](docs/WINDOWS-RELEASE.md) — Windows packaging, EcoBot API routing, and updater setup.
- [`CHANGELOG.md`](CHANGELOG.md) — Release notes starting from `v0.1.0-beta.1`.

## License

Source code is licensed under the [Apache License 2.0](LICENSE). Attribution notices are in [NOTICE](NOTICE).

The **EcoCore**, **EcoCore Design Studio**, **EcoMotion**, **EcoFlow**, **EcoCode**, and **EcoBot** names and official logos are protected separately — see [TRADEMARK.md](TRADEMARK.md).
