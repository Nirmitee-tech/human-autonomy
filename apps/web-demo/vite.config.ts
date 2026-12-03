import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // The package imports its own data via '@nirmitee/human-body/data/...'. In a
  // workspace there is no node_modules/@nirmitee beside the package's real path,
  // so resolve through the symlink under this app's node_modules instead.
  resolve: { preserveSymlinks: true },
  server: { port: 5199, strictPort: true },
});
