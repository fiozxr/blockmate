# Skills & Extension Guide

BLOCKMATE strictly validates every AI-requested action through `SkillRegistry` (`packages/skills/src/index.ts`). Unsupported skills are explicitly labeled `unsupported` and **never exposed to the LLM planner**.

## Adding a New Skill

Register a `SkillDefinition` inside `createDefaultSkillRegistry()`:

```ts
reg.register({
  id: 'my_skill',
  name: 'My Skill',
  description: 'Clear description shown to the AI planner.',
  category: 'movement',
  supportStatus: 'implemented', // or 'experimental' | 'unsupported'
  timeoutMs: 10000,
  schema: z.object({ distance: z.number().min(1).max(16) }),
  jsonSchema: { type: 'object', properties: { distance: { type: 'number' } } },
  precondition: (ctx) =>
    ctx.adapter.getStatus().state === 'CONNECTED' ? null : 'Not connected.',
  async execute(ctx, params) {
    // Use ctx.adapter, ctx.perception, ctx.memory, ctx.pathfinder, ctx.signal
    return { success: true, message: 'Verified result message.', verified: true };
  },
});
```

## Adding a New Memory Category

Extend `MemoryCategory` in `packages/shared-types/src/index.ts`, update `MemoryCreateSchema`, and add the category option in `apps/dashboard/src/pages/MemoryPage.tsx`.
