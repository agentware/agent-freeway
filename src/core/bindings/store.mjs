import { join } from 'node:path';
import { AF_HOME } from '../config.mjs';
import { JsonFileStore } from '../store/json-file-store.mjs';

const store = new JsonFileStore(join(AF_HOME, 'bindings.json'), []);

function normalizeBinding(binding) {
  const now = new Date().toISOString();
  return {
    id: binding.id || binding.targetKey,
    adapter: binding.adapter,
    targetKey: binding.targetKey,
    targetMeta: binding.targetMeta || {},
    runtime: binding.runtime,
    runtimeMeta: binding.runtimeMeta || {},
    displayName: binding.displayName || binding.targetKey,
    status: binding.status || 'paired',
    createdAt: binding.createdAt || now,
    updatedAt: now,
  };
}

export async function upsertBinding(binding) {
  const normalized = normalizeBinding(binding);
  await store.update((current) => {
    const next = Array.isArray(current) ? [...current] : [];
    const index = next.findIndex((entry) => entry.id === normalized.id);
    if (index >= 0) {
      next[index] = {
        ...next[index],
        ...normalized,
        createdAt: next[index].createdAt || normalized.createdAt,
        updatedAt: normalized.updatedAt,
      };
    } else {
      next.push(normalized);
    }
    return next;
  });
  return normalized;
}

export function listBindings(filter = {}) {
  const bindings = store.read();
  return bindings.filter((binding) => {
    if (filter.adapter && binding.adapter !== filter.adapter) return false;
    if (filter.runtime && binding.runtime !== filter.runtime) return false;
    return true;
  });
}

export function getBinding(bindingId) {
  return listBindings().find((binding) => binding.id === bindingId) || null;
}

export function findBindingByTarget(adapter, targetKey) {
  return listBindings({ adapter }).find((binding) => binding.targetKey === targetKey) || null;
}

export async function deleteBinding(bindingId) {
  await store.update((current) => current.filter((binding) => binding.id !== bindingId));
}
