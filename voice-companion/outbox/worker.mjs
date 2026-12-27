import { pathToFileURL } from 'node:url';
import { createHosts } from '../ahp.mjs';
import { endpointSource } from '../endpoints.mjs';
import { UserError } from '../routing.mjs';
import { Outbox } from './store.mjs';

const waiting = 'Waiting for a complete connection to the approved host.';

export async function deliverPending(outbox, source, signal) {
  const items = outbox.waiting();
  if (!items.length) return;
  // Never refresh, select or reuse a connection belonging to the UI.
  const host = createHosts(source, outbox);
  try {
    try {
      await host.list();
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      return waiting;
    }
    for (const { id } of items) {
      if (signal?.aborted) return;
      if (host.disconnected) return waiting;
      if (outbox.status(id) !== 'waiting') continue;
      try {
        await host.resume(outbox.read(id), signal);
      } catch (error) {
        if (!(error instanceof UserError)) throw error;
        if (host.disconnected) return outbox.waiting().length ? waiting : undefined;
        outbox.hold(id);
      }
    }
  } finally {
    await host.close();
  }
}

export function startWorker(outbox, source, onNotice) {
  const controller = new AbortController();
  let timer, active, notice;
  async function check() {
    const previous = notice;
    try {
      notice = await deliverPending(outbox, source, controller.signal);
    } catch {
      notice = 'Outbox check failed. Check local storage and the host before sending again.';
    }
    if (notice && notice !== previous) onNotice?.(notice);
    if (!controller.signal.aborted) timer = setTimeout(() => { active = check(); }, 15_000);
  }
  active = check();
  return {
    get notice() { return notice; },
    async stop() {
      controller.abort();
      clearTimeout(timer);
      await active;
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let outbox, worker;
  try {
    const source = endpointSource(process.env);
    outbox = new Outbox();
    worker = startWorker(outbox, source, console.error);
    console.log('Local outbox worker running. Ctrl+C stops checks without deleting pending items.');
    await new Promise(resolve => process.once('SIGINT', resolve));
  } catch (error) {
    console.error(error instanceof UserError ? error.message : 'Cannot open the Windows outbox.');
    process.exitCode = 1;
  } finally {
    await worker?.stop();
    outbox?.close();
  }
}
