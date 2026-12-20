/**
 * Standalone integration check in the source monorepo, outside test:core.
 * From app/: npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-ai-server-installer.ts
 * Runs the matching runtime's config loader offline on synthetic wizard exports.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runtimeComposeFile, runtimeEnvFile, RUNTIME_PROVIDERS, type RuntimeProvider } from '../src/lib/ai-server';

const compose = runtimeComposeFile({ image: 'example.test/runtime', version: 'test-version' });
const example = readFileSync(resolve('../runtime/compose.example.yml'), 'utf8')
  .replace(/^#.*\n/, '').replace('ghcr.io/OWNER/agent-runtime:VERSION', 'example.test/runtime:test-version');
assert.equal(compose.trim(), example.trim(), 'the installer and the checked-in example have the same limits');
for (const setting of [
  'init: true', 'stop_grace_period: 45s', 'cap_drop: [ALL]', 'security_opt: ["no-new-privileges:true"]',
  'mem_limit: 3g', 'memswap_limit: 3g', 'cpu_period: 100000', 'cpu_quota: 200000', 'pids_limit: 256',
  'driver: json-file', 'options: { max-size: "10m", max-file: "3" }', '# ports: ["127.0.0.1:8080:8080"]',
]) assert.ok(compose.split('\n').some((line) => line.trim() === setting), setting);
assert.doesNotMatch(compose, /^\s*ports:/m);
assert.doesNotMatch(compose, /^\s*cpus:/m, 'Docker rejects a cpus value above the host CPU count');

const base = {
  pmUrl: 'https://pm.example.test', key: 'pk_live_' + 'a'.repeat(48),
  timeZone: 'Europe/Dublin', backupPassphrase: 'test-only-backup-passphrase',
};
const files = (['codex', 'openai', 'anthropic'] as const).map((provider: RuntimeProvider) => {
  const model = RUNTIME_PROVIDERS[provider].models[0]?.value;
  const providerKey = provider === 'codex' ? undefined : 'sk-synthetic-only';
  const file = runtimeEnvFile({ ...base, provider, providerKey, model });
  const manual = providerKey && runtimeEnvFile({ ...base, provider, model, keyOnServer: true });
  return { file, provider, model: model ?? 'auto', providerKey, manual };
});

execFileSync('python3', ['-IB', '-c', `
import json, sys
sys.path.insert(0, sys.argv[1])
from agent_runtime.config import ConfigError, load

for case in json.load(sys.stdin):
    env = {}
    for line in case["file"].splitlines():
        if not line or line.startswith("#"):
            continue
        name, value = line.split("=", 1)
        assert name not in env
        env[name] = value
    settings = load(env)
    assert settings.provider == case["provider"]
    assert settings.model == case["model"]
    assert settings.model_auto == (settings.provider == "codex")
    assert settings.backups_enabled
    if settings.provider_key_env:
        key = settings.provider_key_env
        assert env[key] == case["providerKey"]
        assert case["manual"].replace(key + "=\\n", key + "=" + env[key] + "\\n") == case["file"]
        try:
            load({**env, key: ""})
        except ConfigError as error:
            assert key in str(error)
        else:
            raise AssertionError("runtime accepted empty provider credential")
    for bad in ([""] if settings.model_auto else ["", "auto"]):
        try:
            load({**env, "MODEL": bad})
        except ConfigError as error:
            assert "MODEL" in str(error)
        else:
            raise AssertionError("runtime accepted invalid model")
`, resolve('../runtime')], { input: JSON.stringify(files), env: { NODE_ENV: 'test', PATH: process.env.PATH } });

for (const provider of ['openai', 'anthropic'] as const) {
  for (const model of [undefined, '', 'auto', 'AUTO', 'not-a-model', 'bad\nMODEL=auto']) {
    assert.throws(() => runtimeEnvFile({ ...base, provider, model, providerKey: 'sk-synthetic-only' }), /model/i);
  }
}
console.log('AI server installer: all three exports and invalid model controls passed.');
