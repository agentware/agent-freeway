export function buildRuntimeEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const key of Object.keys(env)) {
    if (key.startsWith('TICLAWK_')) {
      delete env[key];
    }
  }
  return env;
}
