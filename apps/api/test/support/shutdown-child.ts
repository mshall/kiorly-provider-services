/** Child process of graceful-shutdown.int.spec.ts: boots the REAL provider (bootstrapProvider), plus one slow HTTP route and one slow outbox handler. Test only. */
import http from 'node:http';
import { bootstrapProvider } from '../../src/provider-bootstrap';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const origEmit = http.Server.prototype.emit as (...a: unknown[]) => boolean;
http.Server.prototype.emit = function (this: http.Server, ev: string, ...a: unknown[]) {
  if (ev === 'request') {
    const [req, res] = a as [http.IncomingMessage, http.ServerResponse];
    if (req.url === '/__slow') {
      console.log('SLOW_STARTED');
      void sleep(Number(process.env.SLOW_MS ?? 3000)).then(() => { res.statusCode = 200; res.end('done'); console.log('SLOW_DONE'); });
      return true;
    }
  }
  return origEmit.call(this, ev, ...a);
} as typeof http.Server.prototype.emit;

(async () => {
  const app = await bootstrapProvider();
  const outbox = app.get(OutboxService, { strict: false });
  outbox.register('w560.slow', async () => { console.log('OUTBOX_STARTED'); await sleep(Number(process.env.OUTBOX_SLOW_MS ?? 2000)); console.log('OUTBOX_DONE'); });
  await outbox.enqueue(app.get(PrismaService, { strict: false }), { type: 'w560.slow', aggregateType: 'W560', aggregateId: `w560-${Date.now()}`, payload: {} });
  console.log('CHILD_READY');
})().catch((e) => { console.error('CHILD_FAILED', e); process.exit(2); });
