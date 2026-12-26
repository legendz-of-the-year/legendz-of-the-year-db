import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['testes/**/*.test.js'],
    testTimeout: 20000,
    hookTimeout: 120000, // cada arquivo sobe um Postgres em memória e roda todas as migrações
  },
});
