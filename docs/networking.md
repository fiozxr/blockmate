# Networking, LAN Discovery & Compatibility

## Transports

- **RakNet (UDP `19132`)**: Standard legacy Bedrock transport used by many Bedrock Dedicated Servers, custom servers, and LAN worlds. BLOCKMATE sends genuine RakNet `Unconnected Ping (0x01)` broadcasts across all active IPv4 subnet broadcast addresses and parses `Unconnected Pong (0x1c)` MOTDs.
- **NetherNet (WebRTC / UDP `7551`)**: Modern Bedrock transport supported via `nethernet@1.1.2` (`werift` pure-JS WebRTC stack) and `bedrock-protocol@3.62.0`.

## Adding a New Networking Transport

Implement the `MinecraftAdapter` interface from `@blockmate/minecraft` and wire it into `apps/backend/src/server.ts`. Neither the AI subsystem, planner, memory, skills, nor dashboard depends directly on `bedrock-protocol`.

## Real-World Limitations

- **Guest Wi-Fi / AP isolation / Docker NAT / WSL**: UDP broadcast discovery will not cross isolated subnets. Use **Manual Server / World Connection** with the host's LAN IP and port.
- **Android-Hosted Worlds**: Newer Minecraft PE/Bedrock builds may advertise via NetherNet or Xbox Live session signalling rather than RakNet UDP 19132.
- **Firewalls**: Ensure UDP `19132` (RakNet) and/or UDP `7551` (NetherNet LAN) are permitted on the host device.
- **Realms**: Direct Realms joining is not yet exposed in the dashboard UI (supported by `bedrock-protocol` at the library level).
