import { debugError } from './logger.mjs';

/**
 * The Bus.
 *
 * The Bus is the inbound serialization queue.
 *
 * Runtimes register themselves under a name (`claude_code`, `codex`,
 * `openclaw`, ...). Adapters call `dispatchToAgent` to route an inbound
 * message into the correct runtime.
 *
 * Inbound serialization (adapter → runtime) is enforced per
 * `(runtimeName, key)` so the same agent session can't be poked
 * concurrently. The key is opaque to the bus — adapters typically pass a
 * channel id or a session id.
 *
 * Outbound delivery does not go through the bus; runtimes call adapter
 * methods directly through the runtime context passed in by core.
 */

export class Bus {
  constructor() {
    this._runtimes = new Map(); // name -> async (msg) => any
    this._inFlight = new Map(); // `${name}:${key}` -> Promise
    this._listeners = new Map(); // event -> Set<fn>
  }

  /**
   * Register a runtime handler under `name`.
   * `handler(msg)` is invoked by `dispatchToAgent` and may return a
   * Promise that resolves when the runtime has handled the message.
   */
  registerRuntime(name, handler) {
    if (typeof handler !== 'function') {
      throw new Error(`Bus.registerRuntime: handler for "${name}" must be a function`);
    }
    this._runtimes.set(name, handler);
  }

  hasRuntime(name) {
    return this._runtimes.has(name);
  }

  /**
   * Route an inbound message to a runtime, serialized per
   * `(runtimeName, key)`. Subsequent calls with the same key wait for
   * the previous one to settle (resolved or rejected).
   */
  async dispatchToAgent(runtimeName, key, msg) {
    const handler = this._runtimes.get(runtimeName);
    if (!handler) {
      throw new Error(`Bus.dispatchToAgent: no runtime registered: ${runtimeName}`);
    }

    const lockKey = `${runtimeName}:${key || ''}`;
    const prev = this._inFlight.get(lockKey) || Promise.resolve();
    const next = prev.catch(() => undefined).then(() => handler(msg));
    this._inFlight.set(lockKey, next);
    try {
      return await next;
    } finally {
      if (this._inFlight.get(lockKey) === next) {
        this._inFlight.delete(lockKey);
      }
    }
  }
  on(event, fn) {
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event).add(fn);
  }

  off(event, fn) {
    const set = this._listeners.get(event);
    if (set) set.delete(fn);
  }

  emit(event, payload) {
    const set = this._listeners.get(event);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(payload);
      } catch (err) {
        debugError('bus', 'listener threw during emit', {
          event,
          error: err?.message || String(err),
        });
      }
    }
  }
}
