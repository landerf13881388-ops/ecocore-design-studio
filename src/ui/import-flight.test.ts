import { describe, expect, it } from 'vitest';
import { beginImportFlight, endImportFlight, isImportFlightOpen } from './import-flight';

describe('import flight flag', () => {
  it('opens and closes symmetrically', () => {
    expect(isImportFlightOpen()).toBe(false);
    beginImportFlight();
    expect(isImportFlightOpen()).toBe(true);
    endImportFlight();
    expect(isImportFlightOpen()).toBe(false);
  });

  it('counts overlapping imports and never goes negative', () => {
    beginImportFlight();
    beginImportFlight();
    endImportFlight();
    expect(isImportFlightOpen()).toBe(true);
    endImportFlight();
    endImportFlight();
    endImportFlight();
    expect(isImportFlightOpen()).toBe(false);
  });
});
