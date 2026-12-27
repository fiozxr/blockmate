# Getting Started — Complete Step-by-Step Guide for Players

This guide walks you through everything from downloading **BLOCKMATE** to seeing your AI companion spawn inside your **Minecraft Bedrock Edition** world and talking to it naturally.

> **Important:** Your existing Minecraft world stays right where it is (your PC, phone, console, or server). You do **not** need to move or upload your world.

---

## Step 1: Install Prerequisites (One Time)

1. **Install Node.js LTS (`>= 22.5`)**: download from https://nodejs.org/ and run the installer.
   - Verify in a terminal: `node -v`
2. **Linux only (if building native addons)**:
   ```bash
   sudo apt update && sudo apt install -y build-essential cmake python3
   ```
3. *(Optional, for free local AI)* **Install Ollama**: https://ollama.com/
   - Then pull a model:
     ```bash
     ollama pull qwen2.5:7b
     # Or smaller model for low-RAM PCs:
     ollama pull qwen2.5:3b
     ```

---

## Step 2: Download & Launch BLOCKMATE (One Command!)

```bash
git clone https://github.com/fiozxr/blockmate.git
cd blockmate
```

### Linux / macOS
```bash
./start.sh
```

### Windows
Double-click **`start.bat`** (or run `start.bat` in Command Prompt / PowerShell).

### Manual Alternative
```bash
pnpm bootstrap # creates .env, installs deps, builds everything, runs check
pnpm start     # launches BLOCKMATE at http://127.0.0.1:4780
```

The launcher automatically:
1. Checks your Node.js version and installs `pnpm` if missing.
2. Creates `.env` from `.env.example`.
3. Installs dependencies and builds the backend + dashboard on first run.
4. Runs `pnpm check` to verify your environment and Ollama status.
5. Opens **http://127.0.0.1:4780** in your browser.

---

## Step 3: Set Up the Bot's Separate Microsoft / Xbox Account

BLOCKMATE joins as an **independent player**, so it needs its own free Microsoft/Xbox account (separate from your personal Minecraft account).

1. Create a free Microsoft account at https://signup.live.com/ (if you don't already have a second one).
2. Sign in at https://www.xbox.com/ once to create an **Xbox Gamertag** for the bot.
3. Visit **Xbox Online Safety & Privacy Settings**: https://account.xbox.com/settings
   - Set **You can join multiplayer games** → **Allow**
   - Set **You can add friends** → **Allow**
   - Set **Others can communicate with voice, text, or invites** → **Everybody** (or **Friends**)
   - Save changes.
   - *(If the bot account is a child/family account, a parent account must approve these settings in Microsoft Family Safety.)*
4. Add the bot's Gamertag as a **Friend** from your personal Minecraft/Xbox account (recommended for Android/LAN worlds).

### Sign the Bot Into BLOCKMATE
1. In the BLOCKMATE dashboard (**Overview** or **Settings**), click **Sign in with Microsoft**.
2. BLOCKMATE shows a short **device code** and a link to **`https://microsoft.com/link`**.
3. Open that link in any browser, sign in with the **bot's** Microsoft account, and enter the code.
4. Wait a few seconds — the bot's **Gamertag**, **XUID**, and **Bedrock Token** status appear automatically.
   - BLOCKMATE **never** asks for your password, **never** logs tokens, and encrypts everything locally with **AES-256-GCM**.

---

## Step 4: Configure AI (Optional — Free Local or API)

You can connect the bot to a world even before configuring AI, or set up AI right away:

1. Open **AI Providers** in the dashboard.
2. **Option A — Ollama (Free & Local, Default)**:
   - Make sure Ollama is running (`ollama serve` or the Ollama desktop app).
   - Pick your pulled model (e.g. `qwen2.5:7b` or `qwen2.5:3b`) and click **Test**.
3. **Option B — OpenAI-Compatible API**:
   - Click **Add Provider** → choose **OpenAI-Compatible API**.
   - Enter the Base URL (e.g. `https://api.openai.com/v1`, `https://openrouter.ai/api/v1`, or local LM Studio `http://localhost:1234/v1`), model name, and API key.
   - Click **Save Provider**, **Test**, then **Set Active**.
   - API keys are encrypted at rest and never sent back to the browser.

---

## Step 5: Prepare Your Minecraft Bedrock World

Choose your setup below:

### A. Windows PC / Android (Pocket Edition) / iOS (LAN World)
1. Launch Minecraft Bedrock and open your existing world.
2. Open **Pause → Settings → Multiplayer**.
3. Turn **ON**:
   - **Multiplayer Game**
   - **Visible to LAN Players**
4. Make sure the computer running BLOCKMATE is on the **exact same Wi-Fi / LAN network** as the host device.
   - ⚠️ **Do NOT use guest Wi-Fi** (most routers enable AP/client isolation which blocks LAN discovery).
5. Find the host device's local IPv4 address just in case you need manual entry:
   - **Windows**: run `ipconfig` → look for `IPv4 Address` (e.g. `192.168.1.42`).
   - **Android**: Settings → Wi-Fi → tap your connected network → look for `IP address`.
   - **iOS**: Settings → Wi-Fi → tap `(i)` next to your network → look for `IP Address`.
   - **Linux**: run `hostname -I`.

### B. Bedrock Dedicated Server (BDS) or Hosted Server
1. Ensure you have the server **IP / hostname** and **port** (default `19132`).
2. Leave `online-mode=true` (recommended) and make sure the bot is signed in via Step 3.
   - If the server is a local test server with `online-mode=false`, check **Offline / unauthenticated test server mode** in BLOCKMATE.
3. If your server has an allowlist (`allow-list=true`), run on the server console:
   ```text
   allowlist add "<BotGamertag>"
   ```

### C. Consoles (Xbox / PlayStation / Switch)
- Consoles restrict direct LAN discovery from third-party devices. The reliable approach is running a free **Bedrock Dedicated Server** on your PC/Linux box (copy your world folder over) or joining via an Xbox friend session / Realm.

---

## Step 6: Connect BLOCKMATE to Your World

1. Open **World Connection** in the BLOCKMATE dashboard (`http://127.0.0.1:4780`).
2. Click **Rescan LAN**.
   - Discovered worlds appear with their name, transport (`raknet` or `nethernet`), version, player count, and latency.
3. Click **Connect** on your world!
   - **If your world doesn't appear automatically**, use **Manual Server / World Connection**:
     - Enter the **Host / IP** (from Step 5) and **Port** (`19132` for RakNet).
     - Leave **Transport** on `Auto` (or choose `RakNet` / `NetherNet` explicitly).
     - Leave **Version** blank to auto-detect (or specify e.g. `1.21.50` / `1.26.70`).
     - Click **Ping Server** to test reachability, then **Connect to World**.
4. Watch the connection badge move through the real lifecycle:
   `SERVER_SELECTED → AUTHENTICATING → CONNECTING → SPAWNING → INITIALIZING → CONNECTED`
5. BLOCKMATE only displays **`CONNECTED`** once the bot has actually **spawned** into your world!
6. Look around in Minecraft — you should see the bot's Gamertag standing in your world as a separate player.

---

## Step 7: Talk to Your Companion Naturally

You can talk to BLOCKMATE **directly inside Minecraft in-game chat** OR in the **Companion** tab of the dashboard. No slash commands required!

Try saying:
- `"Hey, follow me!"` — starts following you immediately
- `"Status"` — reports position, health, hunger, and current task
- `"Remember this location as home"` — saves your current spot permanently in SQLite
- `"Go back to home"` — navigates back to the saved coordinates
- `"Jump"` — jumps
- `"Stay here"` / `"Stop"` — cancels all active tasks and stops moving immediately
- `"Defend me"` — targets the nearest hostile mob within reach
- Any natural conversation or question (routed to your active Ollama / OpenAI-compatible AI model)

Use the **Autonomy Mode** switcher in **Companion** to choose:
- **Manual**: only acts on explicit instructions
- **Assistant** *(default)*: follows instructions and performs helpful subtasks
- **Companion**: stays near you with survival safety enabled
- **Autonomous**: pursues survival & objectives independently

Press the red **STOP** button anytime to interrupt everything immediately.

---

## Quick Troubleshooting

| Problem | Fix |
| --- | --- |
| No worlds appear in **Rescan LAN** | Confirm both devices are on the same non-guest Wi-Fi; check **Visible to LAN Players**; allow UDP `19132` & `7551` in firewall; use **Manual Server / World Connection** with the host IPv4 address. |
| **Android-hosted world not found** | Newer Minecraft PE versions may use NetherNet (`7551`) or Xbox Live session signalling instead of RakNet (`19132`). Try adding the bot as an Xbox Friend and using the phone's Wi-Fi IP + Manual Connection. |
| `PROTOCOL_MISMATCH` / "Outdated client" | Leave **Version** blank to auto-detect. Supported versions in `bedrock-protocol@3.62.0`: `1.16.201` – `1.26.70`. |
| Authentication fails / "Multiplayer blocked" | Make sure the bot account has an Xbox Gamertag and multiplayer is set to **Allow** at https://account.xbox.com/settings. |
| AI says "provider unavailable" | Run `ollama serve` and confirm `ollama list` shows your model — or switch to an OpenAI-compatible provider in **AI Providers**. Deterministic commands (`follow me`, `stop`, `status`, `remember this as home`) still work even with AI offline! |
| Environment check | Run `pnpm check` anytime for a fast diagnostic summary. |

See [docs/troubleshooting.md](troubleshooting.md) for deeper technical diagnostics.
