import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export class JsonFileStore {
  constructor(filePath, fallbackValue) {
    this.filePath = filePath;
    this.fallbackValue = fallbackValue;
    this._pending = Promise.resolve();
  }

  read() {
    if (!existsSync(this.filePath)) return structuredClone(this.fallbackValue);
    try {
      return JSON.parse(readFileSync(this.filePath, 'utf8'));
    } catch {
      return structuredClone(this.fallbackValue);
    }
  }

  async write(nextValue) {
    return this._queue(() => {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const tempPath = `${this.filePath}.tmp`;
      writeFileSync(tempPath, `${JSON.stringify(nextValue, null, 2)}\n`, { mode: 0o600 });
      renameSync(tempPath, this.filePath);
      return nextValue;
    });
  }

  async update(updater) {
    return this._queue(() => {
      const current = this.read();
      const next = updater(current);
      mkdirSync(dirname(this.filePath), { recursive: true });
      const tempPath = `${this.filePath}.tmp`;
      writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      renameSync(tempPath, this.filePath);
      return next;
    });
  }

  async _queue(task) {
    const run = this._pending.catch(() => undefined).then(task);
    this._pending = run;
    return run;
  }
}
