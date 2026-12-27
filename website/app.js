const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------------------
// 1. Live Isometric Wireframe Voxel + Signal-Mesh Motion Graphics Canvas
// ---------------------------------------------------------------------------
(function initVoxelCanvas() {
  const canvas = document.getElementById('voxel-canvas');
  if (!canvas || REDUCED_MOTION) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let w = 0;
  let h = 0;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let mx = 0;
  let my = 0;

  function resize() {
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();
  window.addEventListener('resize', resize);

  window.addEventListener(
    'pointermove',
    (e) => {
      mx = (e.clientX / w - 0.5) * 2;
      my = (e.clientY / h - 0.5) * 2;
    },
    { passive: true },
  );

  // Unit cube vertices & edges
  const VERTS = [
    [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
    [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
  ];
  const EDGES = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];

  const COUNT = Math.min(18, Math.max(10, Math.floor(window.innerWidth / 90)));
  const cubes = Array.from({ length: COUNT }, (_, i) => ({
    x: Math.random() * w,
    y: Math.random() * h,
    size: 14 + Math.random() * 24,
    vx: (Math.random() - 0.5) * 0.22,
    vy: -0.08 - Math.random() * 0.18,
    rx: Math.random() * Math.PI * 2,
    ry: Math.random() * Math.PI * 2,
    vrx: (Math.random() - 0.5) * 0.008,
    vry: (Math.random() - 0.5) * 0.01,
    depth: 0.4 + (i / COUNT) * 0.8,
    emerald: Math.random() < 0.42,
  }));

  function project(v, rx, ry, size, cx, cy) {
    const [x0, y0, z0] = v;
    const cosY = Math.cos(ry);
    const sinY = Math.sin(ry);
    const x1 = x0 * cosY - z0 * sinY;
    const z1 = x0 * sinY + z0 * cosY;

    const cosX = Math.cos(rx);
    const sinX = Math.sin(rx);
    const y2 = y0 * cosX - z1 * sinX;
    const z2 = y0 * sinX + z1 * cosX;

    const scale = 3.2 / (3.8 + z2);
    return [cx + x1 * size * scale, cy + y2 * size * scale];
  }

  function frame() {
    ctx.clearRect(0, 0, w, h);

    // Subtle neural / RakNet link lines between nearby voxels
    for (let i = 0; i < cubes.length; i++) {
      for (let j = i + 1; j < cubes.length; j++) {
        const a = cubes[i];
        const b = cubes[j];
        const ax = a.x + mx * 22 * a.depth;
        const ay = a.y + my * 18 * a.depth;
        const bx = b.x + mx * 22 * b.depth;
        const by = b.y + my * 18 * b.depth;
        const dist = Math.hypot(ax - bx, ay - by);
        if (dist < 220) {
          const alpha = (1 - dist / 220) * 0.14;
          ctx.strokeStyle = `rgba(16, 185, 129, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
          ctx.stroke();
        }
      }
    }

    // Wireframe cubes
    for (const c of cubes) {
      c.x += c.vx;
      c.y += c.vy;
      c.rx += c.vrx;
      c.ry += c.vry;

      if (c.y < -60) c.y = h + 60;
      if (c.x < -60) c.x = w + 60;
      if (c.x > w + 60) c.x = -60;

      const cx = c.x + mx * 22 * c.depth;
      const cy = c.y + my * 18 * c.depth;
      const pts = VERTS.map((v) => project(v, c.rx, c.ry, c.size, cx, cy));

      ctx.strokeStyle = c.emerald
        ? `rgba(16, 185, 129, ${(0.22 + c.depth * 0.22).toFixed(2)})`
        : `rgba(161, 161, 170, ${(0.1 + c.depth * 0.1).toFixed(2)})`;
      ctx.lineWidth = c.emerald ? 1.15 : 0.85;
      ctx.beginPath();
      for (const [a, b] of EDGES) {
        ctx.moveTo(pts[a][0], pts[a][1]);
        ctx.lineTo(pts[b][0], pts[b][1]);
      }
      ctx.stroke();
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
})();

// ---------------------------------------------------------------------------
// 2. Scroll Progress + Sticky Nav Blur
// ---------------------------------------------------------------------------
const progressBar = document.getElementById('scroll-progress');
const navbar = document.getElementById('navbar');
window.addEventListener(
  'scroll',
  () => {
    const doc = document.documentElement;
    const pct = (doc.scrollTop / Math.max(1, doc.scrollHeight - doc.clientHeight)) * 100;
    if (progressBar) progressBar.style.width = `${pct.toFixed(2)}%`;
    navbar?.classList.toggle('scrolled', doc.scrollTop > 20);
  },
  { passive: true },
);

// ---------------------------------------------------------------------------
// 3. Scroll Reveal Observer
// ---------------------------------------------------------------------------
const revealObs = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add('visible');
        revealObs.unobserve(entry.target);
      }
    }
  },
  { threshold: 0.12, rootMargin: '0px 0px -40px 0px' },
);
document.querySelectorAll('.reveal').forEach((el) => revealObs.observe(el));

// ---------------------------------------------------------------------------
// 4. Spotlight Cursor Tracking & Magnetic Buttons
// ---------------------------------------------------------------------------
document.querySelectorAll('.spotlight').forEach((el) => {
  el.addEventListener(
    'pointermove',
    (e) => {
      const r = el.getBoundingClientRect();
      el.style.setProperty('--mx', `${e.clientX - r.left}px`);
      el.style.setProperty('--my', `${e.clientY - r.top}px`);
    },
    { passive: true },
  );
});

if (!REDUCED_MOTION) {
  document.querySelectorAll('.magnetic').forEach((btn) => {
    btn.addEventListener('pointermove', (e) => {
      const r = btn.getBoundingClientRect();
      const x = (e.clientX - (r.left + r.width / 2)) * 0.16;
      const y = (e.clientY - (r.top + r.height / 2)) * 0.2;
      btn.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    });
    btn.addEventListener('pointerleave', () => {
      btn.style.transform = 'translate(0, 0)';
    });
  });
}

// ---------------------------------------------------------------------------
// 5. Typewriter Quick-Start Terminal
// ---------------------------------------------------------------------------
(function typeTerminal() {
  const el = document.getElementById('typed-terminal');
  if (!el) return;
  const lines = [
    { html: '<span class="c"># 1. Clone BLOCKMATE</span>\n' },
    { html: 'git clone https://github.com/fiozxr/blockmate.git\n' },
    { html: 'cd blockmate\n\n' },
    { html: '<span class="c"># 2. One-command setup &amp; launch</span>\n' },
    { html: './start.sh   <span class="c"># Linux / macOS</span>\n' },
    { html: 'start.bat    <span class="c"># Windows (double-click)</span>\n\n' },
    { html: '<span class="c"># 3. Optional free local AI</span>\n' },
    { html: 'ollama pull qwen2.5:7b\n\n' },
    { html: '<span class="ok">→ BLOCKMATE online at http://127.0.0.1:4780</span>' },
  ];

  if (REDUCED_MOTION) {
    el.innerHTML = lines.map((l) => l.html).join('');
    return;
  }

  // Static HTML is pre-rendered for SEO; animate only in live browsers.
  el.innerHTML = '';
  let idx = 0;
  function nextLine() {
    if (idx >= lines.length) return;
    el.innerHTML += lines[idx].html;
    idx++;
    setTimeout(nextLine, idx === 4 || idx === 6 ? 340 : 210);
  }
  setTimeout(nextLine, 420);
})();

// ---------------------------------------------------------------------------
// 6. Sliding Pill Tabs
// ---------------------------------------------------------------------------
const tabs = [...document.querySelectorAll('.tab')];
const indicator = document.getElementById('tab-indicator');

function positionIndicator(activeBtn) {
  if (!indicator || !activeBtn) return;
  indicator.style.width = `${activeBtn.offsetWidth}px`;
  indicator.style.transform = `translateX(${activeBtn.offsetLeft - 4}px)`;
}

tabs.forEach((btn) => {
  btn.addEventListener('click', () => {
    const id = btn.getAttribute('data-tab');
    tabs.forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${id}`)?.classList.add('active');
    positionIndicator(btn);
  });
});

window.addEventListener('resize', () => {
  positionIndicator(document.querySelector('.tab.active'));
});
requestAnimationFrame(() => positionIndicator(document.querySelector('.tab.active')));

// ---------------------------------------------------------------------------
// 7. Copy Buttons
// ---------------------------------------------------------------------------
document.querySelectorAll('[data-copy]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const text = btn.getAttribute('data-copy') || '';
    const original = btn.textContent;
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Copied ✓';
    } catch {
      btn.textContent = 'Copy manually';
    }
    setTimeout(() => {
      btn.textContent = original;
    }, 1600);
  });
});

// ---------------------------------------------------------------------------
// 8. Live Local Backend Probe
// ---------------------------------------------------------------------------
(async function probeLocalBackend() {
  const dot = document.getElementById('status-dot');
  const text = document.getElementById('status-text');
  const link = document.getElementById('live-dashboard-link');
  const isLocal = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
  const target = isLocal ? `${window.location.origin}/api/health` : 'http://127.0.0.1:4780/api/health';
  const dashUrl = isLocal ? window.location.origin : 'http://127.0.0.1:4780';

  try {
    const res = await fetch(target, { signal: AbortSignal.timeout(1800) });
    if (res.ok) {
      const data = await res.json();
      if (data && data.ok) {
        dot?.classList.remove('offline');
        dot?.classList.add('online');
        if (text) text.textContent = `Local BLOCKMATE v${data.version || '0.1.0'} online at 127.0.0.1:4780`;
        if (link) {
          link.href = dashUrl;
          link.hidden = false;
        }
        return;
      }
    }
  } catch {
    // Expected when viewing on GitHub Pages without local backend running
  }
  if (text) text.textContent = 'Start BLOCKMATE locally to link this page directly to your dashboard.';
})();

// ---------------------------------------------------------------------------
// 9. Communication Dispatcher (GitHub Issues & Email)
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
  window.open(`${REPO}/issues/new?${params.toString()}`, '_blank', 'noreferrer');
});

document.getElementById('send-email')?.addEventListener('click', () => {
  const { type, subject, body } = readForm();
  const mailSubject = `[BLOCKMATE ${type.toUpperCase()}] ${subject || 'Feedback'}`;
  const mailBody = body || 'Hi,\n\nI wanted to reach out about BLOCKMATE:\n';
  window.location.href = `mailto:${EMAIL}?subject=${encodeURIComponent(mailSubject)}&body=${encodeURIComponent(mailBody)}`;
});
