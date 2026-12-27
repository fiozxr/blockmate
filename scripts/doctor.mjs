import { existsSync, readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';

const ok = (msg) => console.log(`  [OK]   ${msg}`);
const warn = (msg) => console.log(`  [WARN] ${msg}`);
const fail = (msg) => console.log(`  [FAIL] ${msg}`);

let errors = 0;

console.log('\n  BLOCKMATE Environment Doctor\n');

// 1. Node.js version
const [major, minor] = process.versions.node.split('.').map(Number);
if (major > 22 || (major === 22 && minor >= 5)) {
  ok(`Node.js v${process.versions.node}`);
} else {
  fail(`Node.js v${process.versions.node} is too old — install Node.js >= 22.5 LTS from https://nodejs.org/`);
  errors++;
}

// 2. Native node:sqlite
try {
  await import('node:sqlite');
  ok('Built-in node:sqlite available');
} catch {
  fail('node:sqlite unavailable — upgrade to Node.js >= 22.5');
  errors++;
}

// 3. pnpm
try {
  const v = execSync('pnpm -v', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  ok(`pnpm v${v}`);
} catch {
  fail('pnpm not found — run: npm install -g pnpm');
  errors++;
}

// 4. Config & builds
if (existsSync('.env')) {
  ok('.env file present');
} else {
  warn('.env missing — copy .env.example to .env (or run ./start.sh / start.bat)');
}

if (existsSync('node_modules')) {
  ok('node_modules installed');
} else {
  warn('node_modules missing — run: pnpm install');
}

if (existsSync('apps/backend/dist/index.js') && existsSync('apps/dashboard/dist/index.html')) {
  ok('Backend and dashboard builds ready');
} else {
  warn('Production build missing — run: pnpm build');
}

// 5. Optional Ollama check
let ollamaUrl = 'http://localhost:11434';
if (existsSync('.env')) {
  const match = /^OLLAMA_BASE_URL=(.+)$/m.exec(readFileSync('.env', 'utf8'));
  if (match?.[1]?.trim()) ollamaUrl = match[1].trim().replace(/\/+$/, '');
}
try {
  const res = await fetch(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(1500) });
  if (res.ok) {
    const data = await res.json();
    const models = (data.models ?? []).map((m) => m.name).filter(Boolean);
    if (models.length > 0) {
      ok(`Ollama reachable at ${ollamaUrl} (${models.length} model(s): ${models.slice(0, 4).join(', ')})`);
    } else {
      warn(`Ollama running at ${ollamaUrl} with no models yet — run: ollama pull qwen2.5:7b`);
    }
  } else {
    warn(`Ollama returned HTTP ${res.status} at ${ollamaUrl}`);
  }
} catch {
  warn(`Ollama not running at ${ollamaUrl} (optional — you can still connect to a world or add an OpenAI-compatible API in the dashboard)`);
}

// 6. Active LAN IPv4 addresses (helpful for LAN discovery troubleshooting)
const ips = [];
for (const entries of Object.values(networkInterfaces())) {
  for (const info of entries ?? []) {
    if (info.family === 'IPv4' && !info.internal) ips.push(info.address);
  }
}
if (ips.length > 0) {
  ok(`Active LAN IPv4 interface(s): ${ips.join(', ')}`);
} else {
  warn('No non-loopback IPv4 interface detected — LAN discovery may need manual IP entry');
}

console.log('');
if (errors > 0) {
  console.log(`  Found ${errors} required issue(s). Fix them and re-run: pnpm check\n`);
  process.exit(1);
}
console.log('  Ready! Run ./start.sh (Linux/macOS), start.bat (Windows), or pnpm start.\n');
