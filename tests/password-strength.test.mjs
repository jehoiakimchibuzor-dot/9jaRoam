import test from 'node:test';
import assert from 'node:assert/strict';
import { assessPassword } from '../src/game/systems/PasswordStrength.ts';

test('password must have at least eight characters, letters, a number, and a symbol', () => {
  for (const password of ['short1!', 'longpassword', 'password!!', 'password12']) {
    assert.deepEqual(assessPassword(password), { strength: 'weak', meetsRequirements: false });
  }
});

test('valid passwords are rated good or strong by length and character variety', () => {
  assert.deepEqual(assessPassword('password1!'), { strength: 'good', meetsRequirements: true });
  assert.deepEqual(assessPassword('StrongPass12!'), { strength: 'strong', meetsRequirements: true });
});
