import { createRequire } from 'node:module';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const require = createRequire(import.meta.url);
const pnpmDir = join(process.cwd(), 'node_modules/.pnpm');
const bpEntry = readdirSync(pnpmDir).find((n) => n.startsWith('bedrock-protocol@'));
const { createSerializer } = require(
  join(pnpmDir, bpEntry!, 'node_modules/bedrock-protocol/src/transforms/serializer'),
) as { createSerializer: (v: string) => { createPacketBuffer: (p: { name: string; params: Record<string, unknown> }) => Buffer } };

describe('Bedrock Packet Serialization Regression', () => {
  it('encodes packet_text with category=authored (0x01) on 1.21.130 and 1.26.x, and legacy format on <= 1.21.124', () => {
    for (const version of ['1.21.50', '1.21.124', '1.21.130', '1.26.0', '1.26.70']) {
      const s = createSerializer(version);
      const isModern = version === '1.21.130' || version.startsWith('1.26.');
      const isTransitional130 = version === '1.21.130';

      const params: Record<string, unknown> = isModern
        ? {
            needs_translation: false,
            category: 'authored',
            ...(isTransitional130
              ? { chat: 'chat', whisper: 'whisper', announcement: 'announcement' }
              : {}),
            type: 'chat',
            source_name: 'Bot',
            message: 'hi',
            xuid: '',
            platform_chat_id: '',
            has_filtered_message: false,
          }
        : {
            type: 'chat',
            needs_translation: false,
            source_name: 'Bot',
            message: 'hi',
            xuid: '',
            platform_chat_id: '',
            filtered_message: '',
          };

      const buf = s.createPacketBuffer({ name: 'text', params });
      expect(buf.length).toBeGreaterThan(10);
      expect(buf.readUInt8(0)).toBe(0x09); // text packet id
      if (version.startsWith('1.26.')) {
        // byte 1 = needs_translation (0), byte 2 = category (1 = authored), byte 3 = type (1 = chat)
        expect(buf.readUInt8(1)).toBe(0x00);
        expect(buf.readUInt8(2)).toBe(0x01);
        expect(buf.readUInt8(3)).toBe(0x01);
      }
    }
  });

  it('encodes player_auth_input cleanly on 1.21.50 through 1.26.70 (bitflags vs InputData array)', () => {
    for (const version of ['1.21.50', '1.21.124', '1.26.0', '1.26.40', '1.26.51', '1.26.70']) {
      const s = createSerializer(version);
      const usesArray =
        version === '1.26.40' || version === '1.26.51' || version === '1.26.70';
      const inputData = usesArray ? ['up', 'jumping', 'jump_current_raw'] : { _value: (1n << 10n) | (1n << 6n) };

      const buf = s.createPacketBuffer({
        name: 'player_auth_input',
        params: {
          pitch: 0,
          yaw: 0,
          position: { x: 0, y: 64, z: 0 },
          move_vector: { x: 0, z: 1 },
          head_yaw: 0,
          input_data: inputData,
          input_mode: 'mouse',
          play_mode: 'screen',
          interaction_model: 'touch',
          interact_rotation: { x: 0, z: 0 },
          tick: 1n,
          delta: { x: 0, y: 0, z: 0.21 },
          analogue_move_vector: { x: 0, z: 1 },
          camera_orientation: { x: 0, y: 0, z: 0 },
          raw_move_vector: { x: 0, z: 1 },
        },
      });
      expect(buf.length).toBeGreaterThan(60);
    }
  });

  it('encodes explicit 1.26.70 animate, TransactionUseItem, and player_auth_input block_action packets', () => {
    const s = createSerializer('1.26.70');

    const animBuf = s.createPacketBuffer({
      name: 'animate',
      params: {
        action_id: 'swing_arm',
        runtime_entity_id: 1n,
        data: 0,
        has_swing_source: false,
        hand: 'main_hand',
      },
    });
    expect(animBuf.length).toBeGreaterThan(4);

    const txBuf = s.createPacketBuffer({
      name: 'inventory_transaction',
      params: {
        transaction: {
          legacy: { legacy_request_id: 0 },
          transaction_type: 'item_use',
          actions: [],
          transaction_data: {
            action_type: 'click_block',
            trigger_type: 'player_input',
            block_position: { x: 0, y: 64, z: 0 },
            face: 1,
            hotbar_slot: 0,
            hand: 'main_hand',
            held_item: { network_id: 0 },
            player_pos: { x: 0, y: 64, z: 0 },
            click_pos: { x: 0.5, y: 0.5, z: 0.5 },
            block_runtime_id: 0,
            client_prediction: 'success',
            client_cooldown_state: 'off',
          },
        },
      },
    });
    expect(txBuf.length).toBeGreaterThan(30);

    const paiBlockBuf = s.createPacketBuffer({
      name: 'player_auth_input',
      params: {
        pitch: 10,
        yaw: 45,
        position: { x: 1, y: 64, z: 2 },
        move_vector: { x: 0, z: 0 },
        head_yaw: 45,
        input_data: ['block_action'],
        input_mode: 'mouse',
        play_mode: 'screen',
        interaction_model: 'touch',
        interact_rotation: { x: 10, z: 45 },
        tick: 50000n,
        delta: { x: 0, y: 0, z: 0 },
        block_action: [{ action: 'start_break', position: { x: 2, y: 64, z: 2 }, face: 1 }],
        analogue_move_vector: { x: 0, z: 0 },
        camera_orientation: { x: -0.696, y: -0.174, z: 0.696 },
        raw_move_vector: { x: 0, z: 0 },
      },
    });
    expect(paiBlockBuf.length).toBeGreaterThan(70);
  });
});
