import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyEcoSessionToken } from '../../server/services/ecosystemSso.ts';

const TEST_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAeRm4I60kQEodPckYnYyuYEvXFcsdf5yJKgXZoCPuR+Q=
-----END PUBLIC KEY-----`;

const VALID_TOKEN =
  'eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCIsImtpZCI6ImVjby10ZXN0LTEifQ.eyJpc3MiOiJlY29zeXN0ZW0tc2hlbGwiLCJhdWQiOlsidGVybWluYWwiLCJzdHJhdGxhYiJdLCJzdWIiOiJvd25lciIsIm5hbWUiOiJPd25lciIsInJvbGVzIjpbIm93bmVyIl0sInNpZCI6InRlc3Qtc2Vzc2lvbi0xIiwiaWF0IjoxNzY1MDAwMDAwLCJleHAiOjQxMDI0NDQ4MDB9.8da-mniwLNELlU3hNU6llkvxn0k8s6i8Fi50ggkOPNy6A36BJUzvVpZuW6CzHcUNQlexZiJXKvWi6wjtMCMFAQ';

const EXPIRED_TOKEN =
  'eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCIsImtpZCI6ImVjby10ZXN0LTEifQ.eyJpc3MiOiJlY29zeXN0ZW0tc2hlbGwiLCJhdWQiOlsidGVybWluYWwiLCJzdHJhdGxhYiJdLCJzdWIiOiJvd25lciIsIm5hbWUiOiJPd25lciIsInJvbGVzIjpbIm93bmVyIl0sInNpZCI6InRlc3Qtc2Vzc2lvbi0xIiwiaWF0IjoxNzY1MDAwMDAwLCJleHAiOjE3NjUwMDM2MDB9.L90TrpVVYTdmsfy15oKdPtXPXkVqtr7e7mTWQdMQcMlaaIe_etbDMw1TNF624bbb-UMuo9RtKWYWNyVDqNv6DA';

const WRONGAUD_TOKEN =
  'eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCIsImtpZCI6ImVjby10ZXN0LTEifQ.eyJpc3MiOiJlY29zeXN0ZW0tc2hlbGwiLCJhdWQiOlsib3RoZXIiXSwic3ViIjoib3duZXIiLCJuYW1lIjoiT3duZXIiLCJyb2xlcyI6WyJvd25lciJdLCJzaWQiOiJ0ZXN0LXNlc3Npb24tMSIsImlhdCI6MTc2NTAwMDAwMCwiZXhwIjo0MTAyNDQ0ODAwfQ.dTcd839T1ip1J3rHxbyck45hkAaEO-Z7d0guz6Jka5IDnMDpKJlpYgAD_djTUnup525RAhvQa5ZeV8k42pwHDA';

test('ECOSYSTEM_CONTRACTS §2.4 Ed25519 test vectors', () => {
  const nowSec = 1765010000; // after EXPIRED_TOKEN (1765003600 + 60)

  const v1 = verifyEcoSessionToken(VALID_TOKEN, { publicKeyPem: TEST_PUBLIC_KEY, nowSec });
  assert.equal(v1.ok, true);
  if (v1.ok) {
    assert.equal(v1.claims.sub, 'owner');
    assert.equal(v1.claims.iss, 'ecosystem-shell');
  }

  const v2 = verifyEcoSessionToken(EXPIRED_TOKEN, { publicKeyPem: TEST_PUBLIC_KEY, nowSec });
  assert.equal(v2.ok, false);
  if (!v2.ok) assert.equal(v2.reason, 'expired');

  const v3 = verifyEcoSessionToken(WRONGAUD_TOKEN, { publicKeyPem: TEST_PUBLIC_KEY, nowSec });
  assert.equal(v3.ok, false);
  if (!v3.ok) assert.equal(v3.reason, 'audience');

  const tampered = VALID_TOKEN.slice(0, -2) + (VALID_TOKEN.at(-2) === 'A' ? 'B' : 'A') + VALID_TOKEN.slice(-1);
  const v4 = verifyEcoSessionToken(tampered, { publicKeyPem: TEST_PUBLIC_KEY, nowSec });
  assert.equal(v4.ok, false);
  if (!v4.ok) assert.equal(v4.reason, 'signature');
});
