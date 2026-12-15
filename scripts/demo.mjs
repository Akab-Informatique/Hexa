// Demo stack for prospects: same embedded-PGlite stack as `npm run dev`, but on its own ports and its own data folder, filled with the
// fully fictional "Groupe Comptable Boréal" (SEED_PROFILE=demo) and running in DEMO_MODE=1 (no real e-mail or integration calls).
//   npm run demo          -> web app http://localhost:5180
//   npm run demo:reset    -> wipes .data-demo/ then starts again (back to the original data)
// Data lives in .data-demo/ (git-ignored). Coexists with `npm run dev` (other ports, other folder). Dev only.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { unzipSync, strFromU8 } from "fflate";

const DATA = ".data-demo";
const DEMO_PASSWORD = "DemoBoreal2026!"; // keep in step with apps/instance/src/seed/demoData.ts

if (process.argv.includes("--reset")) {
  fs.rmSync(DATA, { recursive: true, force: true });
  console.log(`[demo] ${DATA}/ removed: starting from the original demo data`);
}

const inUse = (port) =>
  new Promise((resolve) => {
    const s = net.connect({ port, host: "127.0.0.1" });
    s.once("connect", () => { s.destroy(); resolve(true); });
    s.once("error", () => resolve(false));
  });
async function freePort(preferred, avoid = []) {
  for (let p = preferred; p < preferred + 50; p++) {
    if (!avoid.includes(p) && !(await inUse(p))) {
      if (p !== preferred) console.log(`[demo] port ${preferred} is taken, using ${p}`);
      return p;
    }
  }
  throw new Error(`no free port near ${preferred}`);
}

const DB_CONSOLE = await freePort(5435);
const DB_INSTANCE = await freePort(5436, [DB_CONSOLE]);
const CONSOLE_PORT = await freePort(8090);
const INSTANCE_PORT = await freePort(3100);
const WEB_PORT = await freePort(5180);
const MOCK_PORT = await freePort(9199);
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const auth = "Basic " + Buffer.from("admin:admin").toString("base64");
const children = [];

async function startDb(name, port) {
  fs.mkdirSync(`${DATA}/${name}`, { recursive: true });
  const db = await PGlite.create(`${DATA}/${name}`);
  const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: 20 });
  await server.start();
  console.log(`[demo] ${name} database on :${port}`);
}

function run(name, file, env) {
  const p = spawn(process.execPath, ["--import", "tsx", file], { env: { ...process.env, ...env }, stdio: "inherit" });
  p.on("exit", (code) => console.log(`[demo] ${name} exited (${code})`));
  children.push(p);
}

async function waitFor(url, label, tries = 120) {
  for (let i = 0; i < tries; i++) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${label} did not start`);
}

const api = (p, body) =>
  fetch(`http://127.0.0.1:${CONSOLE_PORT}${p}`, {
    method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify(body),
  });

await startDb("demo-console", DB_CONSOLE);
await startDb("demo-instance", DB_INSTANCE);

run("console", "apps/console/src/index.ts", {
  PORT: String(CONSOLE_PORT),
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_CONSOLE}/postgres`,
  ADMIN_PASSWORD: "admin",
  CONSOLE_SECRET: "demo-secret-demo-secret-demo-secret-00",
  PUBLIC_URL: `http://127.0.0.1:${CONSOLE_PORT}`,
});
await waitFor(`http://127.0.0.1:${CONSOLE_PORT}/api/ping`, "console");

// The demo firm: invented name and colours (no real client's identity). Data is seeded by the instance (SEED_PROFILE below).
const version = JSON.parse(fs.readFileSync("package.json", "utf8")).version;
await api("/api/releases", { version, notes: "Demo" });
await api("/api/clients", {
  id: "demo", name: "Groupe Comptable Boréal", domain: "demo.comptableboreal.test", adminEmail: "admin@demo.test", seedProfile: "demo", pinnedVersion: version,
  maxUsers: 25, modules: [],
  branding: { appName: "Groupe Comptable Boréal", primaryColor: "#0f5c63", accentColor: "#f2b84b" },
});

const zipRes = await fetch(`http://127.0.0.1:${CONSOLE_PORT}/api/clients/demo/bundle`, { headers: { authorization: auth } });
const files = unzipSync(new Uint8Array(await zipRes.arrayBuffer()));
const envText = strFromU8(files["hexa-demo/.env"]);
const get = (k) => envText.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1];

// Local stand-in for Mailjet, Microsoft and Intuit (also what DEMO_MODE points at, so nothing real is ever called).
run("mock-services", "scripts/mock-services.mjs", { MOCK_PORT: String(MOCK_PORT) });
await waitFor(`${MOCK}/_mock/mail`, "mock services");

run("instance", "apps/instance/src/index.ts", {
  PUBLIC_URL: `http://localhost:${WEB_PORT}`,
  MAILJET_URL: MOCK, GRAPH_URL: `${MOCK}/graph/v1.0`, MS_LOGIN_URL: `${MOCK}/mslogin`,
  INTUIT_AUTH_URL: `${MOCK}/intuit/connect/oauth2`, INTUIT_TOKEN_URL: `${MOCK}/intuit/oauth2/v1/tokens/bearer`, INTUIT_REVOKE_URL: `${MOCK}/intuit/revoke`, QBO_API_URL: `${MOCK}/qbo`,
  PORT: String(INSTANCE_PORT),
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_INSTANCE}/postgres`,
  CLIENT_ID: get("CLIENT_ID"),
  LICENSE_KEY: get("LICENSE_KEY"),
  CONSOLE_URL: `http://127.0.0.1:${CONSOLE_PORT}`,
  LICENSE_CHECK_MINUTES: "5",
  APP_VERSION: version,
  INITIAL_ADMIN_EMAIL: get("INITIAL_ADMIN_EMAIL"),
  INITIAL_ADMIN_PASSWORD: get("INITIAL_ADMIN_PASSWORD"),
  APP_SECRET: get("APP_SECRET"),
  DEV_ORIGINS: `http://localhost:${WEB_PORT},http://127.0.0.1:${WEB_PORT}`,
  SEED_PROFILE: "demo",
  DEMO_MODE: "1",
  DEV_INVOICE_LOGO_FILE: path.resolve("scripts/demo-assets/boreal-logo-invoice.png"),
  DEV_FAVICON_FILE: path.resolve("scripts/demo-assets/boreal-favicon.png"),
  SHAREPOINT_MOCK: "1",
});
await waitFor(`http://127.0.0.1:${INSTANCE_PORT}/api/health`, "instance", 600); // first start seeds about a year of data

const viteBin = "apps/web/node_modules/vite/bin/vite.js";
const vite = spawn(process.execPath, [fs.existsSync(viteBin) ? path.resolve(viteBin) : path.resolve("node_modules/vite/bin/vite.js"), "--port", String(WEB_PORT), "--strictPort"], {
  cwd: "apps/web", stdio: "inherit", env: { ...process.env, API_URL: `http://127.0.0.1:${INSTANCE_PORT}` },
});
children.push(vite);
await waitFor(`http://localhost:${WEB_PORT}/`, "web app");

console.log(`
[demo] ready  (Groupe Comptable Boréal, DEMO_MODE=1, all data fictional)
  web app:  http://localhost:${WEB_PORT}
    admin    admin@demo.test    / ${DEMO_PASSWORD}   (president, every right)
    employee employe@demo.test  / ${DEMO_PASSWORD}   (staff, limited rights)
    client   client@demo.test   / ${DEMO_PASSWORD}   (client portal, "Saisie et Approbation")
  console:  http://localhost:${CONSOLE_PORT}   (admin / admin)
  api:      http://localhost:${INSTANCE_PORT}
  mocks:    ${MOCK}
  pids:     ${[process.pid, ...children.map((c) => c.pid)].join(" ")}
  reset:    npm run demo:reset
`);

const stop = () => { children.forEach((c) => c.kill()); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
