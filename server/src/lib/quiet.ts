/**
 * "Quiet" work: bulk loads (demo data) that must not reach other systems or
 * fill the bell. Inside runQuiet, events are not emitted (so no webhook goes
 * out) and in-app notifications are not written. The audit trail is still kept.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage<true>();

export function runQuiet<T>(fn: () => Promise<T>): Promise<T> {
  return store.run(true, fn);
}

export function isQuiet(): boolean {
  return store.getStore() === true;
}
