import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureCacheSnapshot, changedCacheEntries } from '../dist/adaptation/side-effects.js';
import { parseDependencyResolutions } from '../dist/adaptation/probe.js';

test('bounded cache observation records changes without exposing file contents or paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'profile-cache-effects-'));
  try {
    const before = captureCacheSnapshot(join(root, 'cache'), 100);
    mkdirSync(join(root, 'cache'));
    writeFileSync(join(root, 'cache', 'private-token'), 'secret-value');
    const after = captureCacheSnapshot(join(root, 'cache'), 100);
    assert.equal(changedCacheEntries(before, after), 1);
    assert.equal(JSON.stringify({changes:changedCacheEntries(before, after)}).includes('secret'), false);
    assert.equal(changedCacheEntries(captureCacheSnapshot(join(root, 'cache'), 0), after), null);
    symlinkSync(join(root, 'cache'), join(root, 'link'));
    assert.equal(captureCacheSnapshot(join(root, 'link'), 100).complete, false);
  } finally { rmSync(root, {recursive:true, force:true}); }
});

test('dependency count requires one well-formed Gradle marker', () => {
  assert.equal(parseDependencyResolutions('ORCHESTRATOR_PROBE_DEPENDENCY_RESOLUTIONS=3\n'), 3);
  assert.equal(parseDependencyResolutions(''), null);
  assert.equal(parseDependencyResolutions('ORCHESTRATOR_PROBE_DEPENDENCY_RESOLUTIONS=3\nORCHESTRATOR_PROBE_DEPENDENCY_RESOLUTIONS=3'), null);
  assert.equal(parseDependencyResolutions('ORCHESTRATOR_PROBE_DEPENDENCY_RESOLUTIONS=-1'), null);
});
