// `npm run dev`: edit a file, save, and the browser refreshes by itself.
// One command runs everything: the pages (served by Vite) and the API, which is answered from inside Vite so a change to the
// server rules (public/js/logic.js) is picked up straight away, with no restart. Data is kept in dev-data.json, the same file
// `npm start` uses. This is only for working on your computer: the live site is deployed with `npm run deploy`.
import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeApi, devEnv } from './tools/dev-api.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataFile = process.env.DATA_FILE || path.join(here, 'dev-data.json');

function giftExchangeApi() {
  return {
    name: 'gift-exchange-api',
    apply: 'serve',
    configureServer(server) {
      const api = makeApi({ loadLogic: () => server.ssrLoadModule('/js/logic.js'), dataFile, env: devEnv() });
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url, 'http://x');
        if (url.pathname.startsWith('/api/')) {
          api(req, res, url).catch((err) => { console.error(err); res.writeHead(500, { 'Content-Type': 'application/json' }); res.end('{"error":"Something went wrong. Please try again."}'); });
          return;
        }
        if (url.pathname === '/admin') { res.writeHead(301, { Location: '/admin/' + url.search }); return res.end(); } // like the live site
        next();
      });
    },
    // The browser does not load logic.js, so tell it to refresh when the server rules change.
    handleHotUpdate({ file, server }) {
      if (file.split(path.sep).join('/').endsWith('/public/js/logic.js')) server.ws.send({ type: 'full-reload' });
    },
  };
}

export default defineConfig({
  root: 'public',
  publicDir: false,
  appType: 'mpa', // two real pages: / (participants) and /admin/
  server: { port: 5173 },
  plugins: [giftExchangeApi()],
});
