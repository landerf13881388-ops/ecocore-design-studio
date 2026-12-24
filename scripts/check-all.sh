#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Regression checklist — run after EVERY change, before every delivery.
#
#   bash scripts/check-all.sh
#
# All four gates must pass. If any gate fails, the change is not safe to
# deliver: fix it or add it to the suite first. New behaviour must always
# arrive together with its own tests, so this checklist keeps guarding it.
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail
cd "$(dirname "$0")/.."

fail=0

echo "── [1/4] Unit + e2e tests (vitest run)"
npx vitest run || fail=1

echo "── [2/4] Type check (tsc --noEmit)"
npx tsc --noEmit || fail=1

echo "── [3/4] Production build (vite build)"
npx vite build || fail=1

if command -v cargo >/dev/null 2>&1; then
  echo "── [4/4] Rust shell check (cargo check)"
  # Match the shipped artifact: Windows .exe. When the cross target is
  # installed (CI/Linux sandbox) check that explicitly; on a native Windows
  # dev box plain `cargo check` already targets the host MSVC toolchain.
  target_args=""
  if rustup target list --installed 2>/dev/null | grep -q 'x86_64-pc-windows-msvc'; then
    target_args="--target x86_64-pc-windows-msvc"
  fi
  (cd src-tauri && cargo check $target_args) || fail=1
else
  echo "── [4/4] cargo not found — skipped (install the Rust toolchain to enable)"
fi

if [ "$fail" -ne 0 ]; then
  echo ""
  echo "✗ CHECKLIST FAILED — do not deliver; fix the failing gate first."
  exit 1
fi

echo ""
echo "✓ ALL GATES GREEN — safe to deliver."
