# Troubleshooting

## LAN Discovery Shows No Worlds
- Confirm the host Minecraft Bedrock world has Multiplayer / Visible to LAN Players enabled.
- Ensure the host and BLOCKMATE machine are on the same local subnet (no guest Wi-Fi client isolation).
- Try **Manual Server / World Connection** using the host's IPv4 address and port (`19132` for RakNet).
- Check firewall rules for UDP `19132` and UDP `7551`.

## Authentication Fails or Bedrock Token Unverified
- Sign in with a **separate** Microsoft account dedicated to the bot.
- Confirm an Xbox Gamertag exists for the account.
- Check Xbox Online Safety / Privacy settings (multiplayer enabled).
- Click **Refresh / Switch Account** if tokens expired.

## Connection Fails With `PROTOCOL_MISMATCH`
- Leave the Version field blank to auto-detect from the server ping advertisement.
- Check supported `minecraft-data` Bedrock versions (`1.16.201` – `1.26.70` in `bedrock-protocol@3.62.0`).

## AI Provider Unreachable
- For Ollama, verify it is running (`curl http://localhost:11434/api/tags`).
- Ensure the configured model name is already pulled (`ollama list`).
- Increase the timeout in Settings if running larger local models on CPU.

## `pnpm install` Blocks `prismarine-xbox-services` or Native Builds
- Ensure `pnpm-workspace.yaml` includes `blockExoticSubdeps: false` and `allowBuilds` for `esbuild` and `raknet-native` (already configured in this repo).

## `node:sqlite` Not Found
- Upgrade Node.js to `>= 22.5.0` (Node 24 or 26 LTS recommended).
