# Architecture Overview

**EcoCore Design Studio** separates deterministic core engines from the React UI shell and the optional desktop host.

## Layers

1. **Core Engines (`src/engine/`)**
   - **Document & Vector Model** — Frames, shapes, text, vector booleans (`polygon-clipping`), assets, and styles.
   - **Auto Layout Engine (`src/engine/layout/`)** — Flexbox/Grid-aligned layout solver with shrink/grow, wrap, min/max constraints, and padding/gap rules.
   - **EcoMotion & EcoFlow (`src/engine/prototype/`)** — Keyframe animation evaluation, spring/bezier curves, playback clock, node-based interactive logic, state management, and HTTP action bindings.
   - **EcoCode (`src/engine/codegen/`)** — Bidirectional generation and synchronization between the document tree and clean frontend code.
   - **EcoBot Agent (`src/engine/agent/`)** — Tool schemas, argument/history sanitizers, model eligibility filtering, direct local LLM client (Ollama / LM Studio), configurable proxy API resolver (`apiBase.ts`), and streaming NDJSON provider adapter.

2. **UI Shell (`src/ui/`)**
   - React 19 + TypeScript + Vite SPA with Tailwind CSS v4.
   - Modular panels for Start Center, Stage/Canvas, Layers, Inspector, Toolbar (dockable to all edges), EcoMotion Timeline, EcoFlow Graph Editor, EcoCode Editor (CodeMirror 6), Settings, and the EcoBot HUD.
   - Pure state helpers decoupled from React rendering and covered by Vitest unit tests.

3. **Backend Proxy (`server.ts`)**
   - Express server mounting Vite middleware in development and exposing `/api/ecobot/health`, `/api/ecobot/test`, `/api/ecobot/models`, and `/api/ecobot/turn`.
   - Packaged desktop builds load static assets from `dist/` and can connect directly to local LLMs or point `/api/ecobot/*` at a hosted HTTPS proxy via `VITE_ECOBOT_API_BASE`.

4. **Desktop Shell (`src-tauri/`)**
   - Tauri v2 shell (`com.ecocore.designstudio`) providing native Windows open/save/export dialogs, streamed large-file reads/writes, recent projects, and autosave recovery (`src-tauri/src/native_file.rs`).
   - Packaged as a per-user **NSIS (`.exe`)** installer via GitHub Actions on `windows-latest`.

## Key Verification Commands

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Strict TypeScript check (`tsc --noEmit`) |
| `npm run test` | Vitest unit and contract test suites |
| `npm run build` | Production frontend bundle (`dist/`) |
| `npm run tauri:build` | Native desktop bundle (requires Rust toolchain) |
