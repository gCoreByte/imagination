# imagination

## Conventions

- Plain Node 22, CommonJS, no build step. Runtime dependencies: `@modelcontextprotocol/sdk`, `zod`, `roughjs`, `@resvg/resvg-js`, and redline (`file:../redline`) for its agent runner. The browser loads nothing from the internet, and the CSP allows only `'self'`.
- redline must not depend on imagination: it talks to imagination over HTTP (`redline/lib/imagination.js`). Comments follow redline's model (`author` reviewer or agent name, `kind` only on agent comments, `status`, `replies`, reopen and changed-since-resolved tracking). Keep the two in step.
- `public/shared.js` is loaded by both the browser and the server (UMD). Keep it free of Node and DOM APIs. Element changes always go through `applyOps`, from the UI and from agents alike.
- The hub listens on `127.0.0.1` only. Every `/api` call needs the token, and `/mcp` needs it as a bearer token. Keep the Host header check.
- UI copy addresses the reader with imperatives ("Click Save version to keep a snapshot."), never "X closes."-style narration.
- Commits carry no AI co-author or "Generated with" lines.
- Run `npm test` before you finish a change.
