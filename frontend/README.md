# DecentraWill frontend

React 19 · TypeScript · Vite 8 · React Router 7 · Tailwind CSS 3.

```bash
npm install
npm run dev      # http://localhost:3000 — proxies /api to http://localhost:4000 (API_PROXY_TARGET)
npm run build    # type-check and production build
npm run lint
```

Set `VITE_API_BASE_URL` only when the API is on a different origin.

Architecture, security UX, routes and portals: [../docs/frontend.md](../docs/frontend.md).
