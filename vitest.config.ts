import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./vitest.setup.ts'],
    testTimeout: 20000,
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: [
      '**/*.pro.test.ts',
      '**/*.audit.test.ts',
      '**/*.stress.test.ts',
      '**/node_modules/**',
      'src/engine/agent/ecobot.test.ts',
      'src/engine/agent/ecobot-qa-scenarios.test.ts',
      'src/engine/codegen/codegen.test.ts',
      'src/engine/prototype/ecoflow.test.ts',
      'src/engine/prototype/ecoflow-layout.test.ts',
      'src/engine/prototype/playbackClock.test.ts',
      'src/ui/ecobot-hud-state.test.ts',
    ],
  },
});
