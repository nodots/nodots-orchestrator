import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The package's build script writes to $FLEET_UI_OUT when it is set, else to dist/.
// scripts/test.sh sets it to a temp directory so a test run never writes into the tree.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: process.env.FLEET_UI_OUT || 'dist',
    emptyOutDir: true,
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{js,jsx}', 'test/**/*.test.{js,jsx}'],
    // Clears location.hash after each test: the shell's state lives there.
    setupFiles: ['test/setup.js'],
  },
});
