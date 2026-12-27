# Authentication & Microsoft/Xbox Account Setup

BLOCKMATE uses its **own separate Microsoft/Xbox account**. Do not sign in with your personal account if you want to play alongside the bot in the same world.

## How Sign-In Works

1. Click **Sign in with Microsoft** in the Overview or Settings page.
2. BLOCKMATE requests an official OAuth device authorization code using `prismarine-auth` (`Titles.MinecraftNintendoSwitch` live flow).
3. Open the official Microsoft link (`https://microsoft.com/link`) in any browser and enter the displayed code.
4. Once authorized, BLOCKMATE:
   - Fetches the Xbox Live token (`userXUID`, `userHash`, `XSTSToken`).
   - Queries the Xbox Live profile API for the bot's Gamertag.
   - Attempts to mint a Bedrock multiplayer token (`getMinecraftBedrockToken`) to validate multiplayer readiness.
   - Saves all tokens encrypted with **AES-256-GCM** inside SQLite (`SecretVault`).

## Security Guarantees

- BLOCKMATE **never** asks for your Microsoft password.
- Raw tokens, JWTs, XSTS tokens, and API keys are **never** written to logs or sent to the frontend.
- On Linux, `SecretVault` checks for `secret-tool` (libsecret / OS keychain). If unavailable, it falls back to a randomly generated 256-bit key stored in `<dataDir>/.master.key` with `0600` permissions (or `BLOCKMATE_MASTER_KEY` env var if provided).

## Account Requirements for Multiplayer

A Microsoft login alone is not enough to join every Bedrock world:
1. The account must have an Xbox profile (Gamertag) created.
2. Xbox privacy settings must permit joining multiplayer games and adding friends.
3. Child/family accounts require parent approval in Microsoft Family Safety settings.
4. Joining Realms or external commercial servers requires appropriate game licenses/invites.
