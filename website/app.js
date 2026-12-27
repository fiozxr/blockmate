const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------------------
// 1. Spatial 3D Isometric Voxel Lattice (touch + mouse reactive, mobile-tuned)
// ---------------------------------------------------------------------------
(function initSpatialVoxels() {
  const canvas = document.getElementById('voxel-stage');
  if (!canvas || REDUCED) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let w = 0;
  let h = 0;
  let dpr = 1;
  let targetX = 0;
  let targetY = 0;
  let curX = 0;
  let curY = 0;
  let rafId = 0;
  let active = true;

  function resize() {
    const rect = canvas.parentElement.getBoundingClientRect();
    w = Math.max(1, rect.width);
    h = Math.max(1, rect.height);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();
  window.addEventListener('resize', resize);

  window.addEventListener(
    'pointermove',
    (e) => {
      targetX = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 0.55;
      targetY = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 0.45;
    },
    { passive: true },
  );

  document.addEventListener('visibilitychange', () => {
    active = !document.hidden;
    if (active) rafId = requestAnimationFrame(render);
  });

  // Build compact floating cube cluster
  const isSmall = window.innerWidth < 768;
  const grid = isSmall ? 3 : 4;
  const nodes = [];
  for (let gx = -grid; gx <= grid; gx++) {
    for (let gz = -grid; gz <= grid; gz++) {
      const dist = Math.hypot(gx, gz);
      if (dist > grid + 0.25) continue;
      if ((gx + gz) % 2 !== 0 && dist > 2.2) continue;
      nodes.push({ gx, gz, dist, phase: gx * 0.7 + gz * 0.55 });
    }
  }

  function iso(x, y, z, t) {
    const yaw = 0.78 + curX * 0.9 + Math.sin(t * 0.22) * 0.14;
    const pitch = 0.62 + curY * 0.45;
    const cx = x * Math.cos(yaw) - z * Math.sin(yaw);
    const cz = x * Math.sin(yaw) + z * Math.cos(yaw);
    const cy = y * Math.cos(pitch) - cz * Math.sin(pitch);
    const scale = Math.min(w, h) * (isSmall ? 0.088 : 0.072);
    return [w * 0.5 + cx * scale, h * 0.53 + cy * scale, cz];
  }

  function drawCube(x, y, z, s, t, glow) {
    const verts = [
      [-s, -s, -s], [s, -s, -s], [s, s, -s], [-s, s, -s],
      [-s, -s, s], [s, -s, s], [s, s, s], [-s, s, s],
    ].map(([vx, vy, vz]) => iso(x + vx, y + vy, z + vz, t));

    const alpha = Math.max(0.05, glow);
    ctx.strokeStyle = glow > 0.36
      ? `rgba(61, 245, 167, ${(alpha * 0.75).toFixed(3)})`
      : `rgba(255, 255, 255, ${(alpha * 0.22).toFixed(3)})`;
    ctx.lineWidth = glow > 0.42 ? 1.15 : 0.75;

    const edges = [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [4, 5], [5, 6], [6, 7], [7, 4],
      [0, 4], [1, 5], [2, 6], [3, 7],
    ];
    ctx.beginPath();
    for (const [a, b] of edges) {
      ctx.moveTo(verts[a][0], verts[a][1]);
      ctx.lineTo(verts[b][0], verts[b][1]);
    }
    ctx.stroke();

    if (glow > 0.46) {
      ctx.fillStyle = `rgba(61, 245, 167, ${((glow - 0.42) * 0.14).toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(verts[0][0], verts[0][1]);
      ctx.lineTo(verts[1][0], verts[1][1]);
      ctx.lineTo(verts[5][0], verts[5][1]);
      ctx.lineTo(verts[4][0], verts[4][1]);
      ctx.closePath();
      ctx.fill();
    }
  }

  const start = performance.now();
  function render(now) {
    if (!active) return;
    const t = (now - start) * 0.001;
    curX += (targetX - curX) * 0.05;
    curY += (targetY - curY) * 0.05;

    ctx.clearRect(0, 0, w, h);

    // Paint back-to-front using radial wave
    const sorted = nodes
      .map((n) => {
        const wave = Math.sin(t * 1.4 - n.dist * 0.9 + n.phase * 0.25);
        const y = wave * 0.42;
        const glow = Math.max(0.12, 0.56 - n.dist * 0.08 + wave * 0.16);
        return { n, y, glow, depth: iso(n.gx, y, n.gz, t)[2] };
      })
      .sort((a, b) => b.depth - a.depth);

    for (const item of sorted) {
      drawCube(item.n.gx * 1.32, item.y, item.n.gz * 1.32, 0.36, t, item.glow);
    }

    rafId = requestAnimationFrame(render);
  }
  rafId = requestAnimationFrame(render);
})();

// ---------------------------------------------------------------------------
// 2. Scroll Progress & Header Elevation
// ---------------------------------------------------------------------------
const progressFill = document.getElementById('progress-fill');
const header = document.getElementById('header');
window.addEventListener(
  'scroll',
  () => {
    const doc = document.documentElement;
    const pct = (doc.scrollTop / Math.max(1, doc.scrollHeight - doc.clientHeight)) * 100;
    if (progressFill) progressFill.style.width = `${pct.toFixed(2)}%`;
    header?.classList.toggle('scrolled', doc.scrollTop > 24);
  },
  { passive: true },
);

// ---------------------------------------------------------------------------
// 3. Mobile Drawer Toggle
// ---------------------------------------------------------------------------
const menuToggle = document.getElementById('menu-toggle');
const mobileDrawer = document.getElementById('mobile-drawer');

function closeDrawer() {
  menuToggle?.setAttribute('aria-expanded', 'false');
  if (mobileDrawer) mobileDrawer.hidden = true;
}

menuToggle?.addEventListener('click', () => {
  const expanded = menuToggle.getAttribute('aria-expanded') === 'true';
  menuToggle.setAttribute('aria-expanded', String(!expanded));
  if (mobileDrawer) mobileDrawer.hidden = expanded;
});

mobileDrawer?.querySelectorAll('a').forEach((a) => a.addEventListener('click', closeDrawer));

// ---------------------------------------------------------------------------
// 4. Hero OS Launcher Switcher + Copy Buttons
// ---------------------------------------------------------------------------
const OS_CMDS = {
  unix: 'git clone https://github.com/fiozxr/blockmate.git && cd blockmate && ./start.sh',
  win: 'git clone https://github.com/fiozxr/blockmate.git && cd blockmate && start.bat',
};

const heroCmd = document.getElementById('hero-cmd');
const heroCopy = document.getElementById('hero-copy');
document.querySelectorAll('.os-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const os = btn.getAttribute('data-os');
    document.querySelectorAll('.os-btn').forEach((b) => {
      b.classList.remove('active');
      b.setAttribute('aria-selected', 'false');
    });
    btn.classList.add('active');
    btn.setAttribute('aria-selected', 'true');
    const cmd = OS_CMDS[os] || OS_CMDS.unix;
    if (heroCmd) heroCmd.textContent = cmd;
    heroCopy?.setAttribute('data-copy', cmd);
  });
});

document.querySelectorAll('[data-copy]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const text = btn.getAttribute('data-copy') || '';
    const orig = btn.textContent;
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Copied ✓';
    } catch {
      btn.textContent = 'Select text';
    }
    setTimeout(() => { btn.textContent = orig; }, 1600);
  });
});

// ---------------------------------------------------------------------------
// 5. Interactive 5-Step Player Walkthrough
// ---------------------------------------------------------------------------
const STEPS = [
  {
    state: 'STEP 01 · BOOTSTRAP',
    badge: 'AUTO',
    title: 'Run the one-command launcher',
    text: 'Requires Node.js >= 22.5. The script checks your runtime, installs pnpm if missing, copies .env, builds, runs pnpm check, and opens http://127.0.0.1:4780.',
    code: `./start.sh        # Linux / macOS
start.bat         # Windows (double-click)
pnpm check        # Optional diagnostic anytime`,
    chip: '● Localhost 127.0.0.1:4780',
  },
  {
    state: 'STEP 02 · AUTHENTICATE',
    badge: 'OAUTH',
    title: 'Sign in with a separate Microsoft/Xbox account',
    text: 'In Overview click "Sign in with Microsoft", open microsoft.com/link, and enter the code. Make sure the bot has a Gamertag and multiplayer set to Allow at account.xbox.com/settings.',
    code: `1. Create free Microsoft account -> pick Gamertag
2. account.xbox.com/settings -> Multiplayer: ALLOW
3. Enter device code at https://microsoft.com/link`,
    chip: '● Encrypted AES-256-GCM',
  },
  {
    state: 'STEP 03 · AI BRAIN',
    badge: 'LOCAL / API',
    title: 'Pick Ollama (free) or an OpenAI-compatible API',
    text: 'You can even join a world first! For free offline AI install Ollama and pull a model, or add OpenAI, OpenRouter, LM Studio, or vLLM in AI Providers.',
    code: `ollama pull qwen2.5:7b     # Standard PCs
ollama pull qwen2.5:3b     # Low-RAM hardware`,
    chip: '● Zero mandatory subscriptions',
  },
  {
    state: 'STEP 04 · DISCOVER',
    badge: 'LAN / BDS',
    title: 'Enable Multiplayer & Visible to LAN',
    text: 'Windows, Android, or iOS: Pause → Settings → Multiplayer → turn ON Multiplayer Game and Visible to LAN Players on the same non-guest Wi-Fi. Or enter any BDS IP and port 19132 manually.',
    code: `Host UDP ports:  19132 (RakNet) / 7551 (NetherNet)
BDS allowlist:   allowlist add "<BotGamertag>"`,
    chip: '● RakNet + NetherNet ready',
  },
  {
    state: 'STEP 05 · CONNECTED',
    badge: 'LIVE',
    title: 'Watch it spawn & talk naturally',
    text: 'BLOCKMATE only displays CONNECTED after real spawn confirmation. Look around in Minecraft, then speak in game chat or the Companion tab — no slash commands needed.',
    code: `"Hey, follow me!"
"Remember this location as home"
"Go back to home"
"Status"  /  "Stay here"  /  "Stop"`,
    chip: '● Spawn confirmed',
  },
];

const stageState = document.getElementById('stage-state');
const stageBadge = document.getElementById('stage-badge');
const stageBody = document.getElementById('stage-body');

document.querySelectorAll('.w-step').forEach((btn) => {
  btn.addEventListener('click', () => {
    const idx = Number(btn.getAttribute('data-step'));
    const s = STEPS[idx];
    if (!s) return;
    document.querySelectorAll('.w-step').forEach((b) => {
      b.classList.remove('active');
      b.setAttribute('aria-selected', 'false');
    });
    btn.classList.add('active');
    btn.setAttribute('aria-selected', 'true');
    if (stageState) stageState.textContent = s.state;
    if (stageBadge) stageBadge.textContent = s.badge;
    if (stageBody) {
      stageBody.style.animation = 'none';
      void stageBody.offsetWidth;
      stageBody.style.animation = '';
      stageBody.innerHTML = `
        <h3>${s.title}</h3>
        <p>${s.text}</p>
        <pre class="stage-code"><code>${s.code.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code></pre>
        <div class="stage-foot">
          <span class="state-chip ok">${s.chip}</span>
          <a href="https://github.com/fiozxr/blockmate/blob/main/docs/getting-started.md" target="_blank" rel="noopener noreferrer">Full guide ↗</a>
        </div>`;
    }
  });
});

// ---------------------------------------------------------------------------
// 6. Fast-Path Intent Demo
// ---------------------------------------------------------------------------
const DEMOS = {
  follow: ['"Hey, follow me!"', 'On my way — following nearest player.', 'intent:follow · 0 LLM calls'],
  home: ['"Remember this location as home"', 'Got it — remembered "home" at (104, 65, -38) in SQLite.', 'intent:remember_location · 0 LLM calls'],
  status: ['"Status"', "I'm in overworld at (104, 65, -38), HP 20/20, hunger 19/20. Idle and ready.", 'intent:status · 0 LLM calls'],
  stop: ['"Stop!"', 'Stopped everything.', 'intent:stop · preempted immediately'],
};

const demoOutput = document.getElementById('demo-output');
document.querySelectorAll('.chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const key = chip.getAttribute('data-demo');
    const d = DEMOS[key];
    if (!d || !demoOutput) return;
    document.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');
    demoOutput.innerHTML = `
      <div class="demo-row"><span>YOU</span> ${d[0]}</div>
      <div class="demo-row bot"><span>BOT</span> ${d[1]} <code>${d[2]}</code></div>`;
  });
});

// ---------------------------------------------------------------------------
// 7. Smooth FAQ Accordion
// ---------------------------------------------------------------------------
document.querySelectorAll('.faq-q').forEach((btn) => {
  btn.addEventListener('click', () => {
    const item = btn.closest('.faq-item');
    const open = item?.classList.toggle('open');
    btn.setAttribute('aria-expanded', String(Boolean(open)));
  });
});

// ---------------------------------------------------------------------------
// 8. Scroll Reveal Observer
// ---------------------------------------------------------------------------
const observer = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add('in');
        observer.unobserve(entry.target);
      }
    }
  },
  { threshold: 0.1, rootMargin: '0px 0px -32px 0px' },
);
document.querySelectorAll('.reveal').forEach((el) => observer.observe(el));

// ---------------------------------------------------------------------------
// 9. Live Local Backend Probe
// ---------------------------------------------------------------------------
(async function probeLocal() {
  const dot = document.getElementById('probe-dot');
  const text = document.getElementById('probe-text');
  const btn = document.getElementById('live-dash-btn');
  const isLocal = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
  const endpoint = isLocal ? `${window.location.origin}/api/health` : 'http://127.0.0.1:4780/api/health';
  const dashUrl = isLocal ? window.location.origin : 'http://127.0.0.1:4780';

  try {
    const res = await fetch(endpoint, { signal: AbortSignal.timeout(1800) });
    if (res.ok) {
      const data = await res.json();
      if (data?.ok) {
        dot?.classList.add('online');
        if (text) text.textContent = `Local BLOCKMATE v${data.version || '0.1.0'} online at 127.0.0.1:4780`;
        if (btn) {
          btn.href = dashUrl;
          btn.hidden = false;
        }
        return;
      }
    }
  } catch {
    // Expected when viewing the public landing page without the local daemon running
  }
  if (text) text.textContent = 'Run ./start.sh or start.bat locally to link straight to your dashboard.';
})();

// ---------------------------------------------------------------------------
// 10. Communication Dispatcher (GitHub Issues & Email)
// ---------------------------------------------------------------------------
const REPO = 'https://github.com/fiozxr/blockmate';
const EMAIL = 'fiozurrahman@gmail.com';

function readForm() {
  return {
    type: document.getElementById('msg-type').value,
    subject: document.getElementById('msg-subject').value.trim(),
    body: document.getElementById('msg-body').value.trim(),
  };
}

document.getElementById('send-github')?.addEventListener('click', () => {
  const { type, subject, body } = readForm();
  const title = subject || (type === 'bug' ? 'Bug Report' : type === 'feature' ? 'Feature Request' : 'Question');
  const template = type === 'bug' ? 'bug_report.md' : type === 'feature' ? 'feature_request.md' : '';
  const params = new URLSearchParams();
  if (template) params.set('template', template);
  params.set('title', title);
  if (body) params.set('body', body);
  window.open(`${REPO}/issues/new?${params.toString()}`, '_blank', 'noopener,noreferrer');
});

document.getElementById('send-email')?.addEventListener('click', () => {
  const { type, subject, body } = readForm();
  const mailSubject = `[BLOCKMATE ${type.toUpperCase()}] ${subject || 'Feedback'}`;
  const mailBody = body || 'Hi,\n\nI wanted to reach out about BLOCKMATE:\n';
  window.location.href = `mailto:${EMAIL}?subject=${encodeURIComponent(mailSubject)}&body=${encodeURIComponent(mailBody)}`;
});
