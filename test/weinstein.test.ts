import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSmaAt,
} from '../src/weinstein';

describe('computeSma / computeSmaAt', () => {

  it('computes SMA at an earlier end index', () => {
    // closes[0..4]=1..5 ; SMA3 ending at index 3 (exclusive) → (1+2+3)/3 = 2
    assert.equal(computeSmaAt([1, 2, 3, 4, 5], 3, 3), 2);
  });
});
