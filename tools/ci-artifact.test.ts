import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('diagnostic upload includes the complete source-bound verifier bundle', () => {
  // MANIFEST lists files across campaign/, logs/, tests/, and root metadata.
  // A hand-picked subset cannot replay the manifest even when all its
  // listed files exist in the producing checkout.
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const upload = workflow.split('uses: actions/upload-artifact@v4')[1];
  assert.ok(upload, 'diagnostic artifact upload must be present');
  assert.match(upload, /if: always\(\)/);
  assert.match(upload, /name: ci-evidence-\$\{\{ github\.run_attempt \}\}/);
  assert.match(upload, /path: evidence\/diag-ci-\$\{\{ github\.run_id \}\}\//);
  assert.doesNotMatch(upload, /path: \|/, 'do not replace the complete bundle with a partial file list');
});
