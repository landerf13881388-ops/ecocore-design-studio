# Changelog

All notable changes to **EcoCore Design Studio** will be documented in this file.

## [0.1.0-beta.1] - 2026-12-23

### Added
- Unified workspace shell across **Design**, **EcoMotion**, **EcoFlow**, and **EcoCode**.
- **EcoBot** multi-provider AI agent (`gemini`, `openai`, `anthropic`, `openrouter`, `deepseek`, `groq`, `custom`, plus direct local `Ollama` / `LM Studio`).
- Configurable desktop API proxy base resolver (`VITE_ECOBOT_API_BASE` and `localStorage` override `ecobot.apiBaseUrl.v1`).
- Expressive OLED visor idle companion for EcoBot with natural blinking, pointer gaze, live autonomous mini-Tetris & AI-vs-AI Pong, headphones music vibing, and chaptered mood routines with gentle sleep wake-up transitions.
- Transparent multi-resolution **EcoCore Design Studio** desktop icons (`icon.ico`, `icon.icns`, Appx store icons, and web `favicon.png`).
- Windows **NSIS** installer configuration (`com.ecocore.designstudio`, `currentUser` install mode, safe desktop CSP).
- Automated GitHub Actions workflow (`.github/workflows/release-windows.yml`) for testing, building, and optionally signing Windows beta releases.
- Public repository documentation (`README.md`, `docs/ARCHITECTURE.md`, `docs/WINDOWS-RELEASE.md`).
