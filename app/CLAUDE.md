---
description: How to install, run, test and build the Farol desktop app.
globs: "*.ts, *.tsx, *.html, *.css, *.js, *.jsx, package.json"
alwaysApply: false
---

The Farol desktop app: the Electron main process in `electron/`, the React renderer in `src/`, code both use in `shared/`, and the run service in `service/`. `README.md` explains how they fit together.

- Install with `npm install`. Its `postinstall` step also downloads Electron and rebuilds `node-pty` for it.
- Run the app with `npm run dev`, and build it with `npm run build` (electron-vite).
- Tests use vitest: `npm test`. Type check with `npm run typecheck`.
- The run service is bundled with esbuild: `npm run service:build`.
