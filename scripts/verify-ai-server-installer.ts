/**
 * Standalone integration check in the source monorepo, outside test:core.
 * From app/: npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-ai-server-installer.ts
 * Runs the matching runtime's config loader offline on synthetic wizard exports.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { runtimeEnvFile, RUNTIME_PROVIDERS, type RuntimeProvider } from '../src/lib/ai-server';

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
