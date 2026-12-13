import test from 'node:test';
import assert from 'node:assert/strict';
import { activeVersionIdFromLatestDeployment } from '../../scripts/cloudflare-deployment-utils.mjs';

const older = {
  created_on: '2026-12-12T12:00:00.000Z',
  versions: [{ version_id: '11111111-1111-4111-8111-111111111111', percentage: 100 }],
};
const newer = {
  created_on: '2026-12-13T12:00:00.000Z',
  versions: [{ version_id: '22222222-2222-4222-8222-222222222222', percentage: 100 }],
};

test('active Worker version comes from the newest deployment, regardless of list order', () => {
  assert.equal(activeVersionIdFromLatestDeployment([older, newer]), newer.versions[0].version_id);
  assert.equal(activeVersionIdFromLatestDeployment([newer, older]), newer.versions[0].version_id);
});

test('ambiguous, partial, empty, or malformed latest deployment state is not treated as active', () => {
  assert.equal(activeVersionIdFromLatestDeployment([]), null);
  assert.equal(activeVersionIdFromLatestDeployment([{ ...newer, created_on: 'invalid' }]), null);
  assert.equal(activeVersionIdFromLatestDeployment([older, { ...newer, created_on: older.created_on }]), null);
  assert.equal(activeVersionIdFromLatestDeployment([{ ...newer, versions: [
    { version_id: '22222222-2222-4222-8222-222222222222', percentage: 50 },
    { version_id: '33333333-3333-4333-8333-333333333333', percentage: 50 },
  ] }]), null);
});
