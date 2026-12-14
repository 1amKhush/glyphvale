import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths: the built dist/ works from any folder or subpath (static hosting, itch.io, GitHub Pages).
  base: './',
  build: {
    // three.js alone is ~660 kB minified (165 kB gzipped); it is one cached chunk, so the default 500 kB warning is noise.
    chunkSizeWarningLimit: 700,
    rolldownOptions: {
      output: {
        // three.js changes far less often than the game: its own chunk stays cached between releases.
        codeSplitting: { groups: [{ name: 'three', test: /node_modules[\\/]three/ }] },
      },
    },
  },
});
