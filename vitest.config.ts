import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/track/**/*.test.ts'],
    reporters: ['verbose'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Chaque fichier charge son propre WebAssembly : des processus séparés évitent
    // que les mesures de temps se gênent entre elles.
    pool: 'forks',
  },
});
