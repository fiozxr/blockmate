import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BlockmateServer } from './server.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const dashboardDistDir = resolve(__dirname, '../../dashboard/dist');

async function main(): Promise<void> {
  const server = new BlockmateServer({ dashboardDistDir });
  const port = await server.listen();

  console.log(`\n  BLOCKMATE is running at http://${server.host}:${port}\n`);

  const shutdown = async (signal: string) => {
    server.logs.child('system').info(`Received ${signal}, shutting down gracefully`);
    await server.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Fatal BLOCKMATE startup error:', err);
  process.exit(1);
});
