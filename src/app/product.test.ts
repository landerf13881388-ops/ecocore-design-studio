import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROJECT_FILE_NAME,
  ensureProjectFileName,
  PROJECT_FILE_SUFFIX,
} from './product';

describe('project file identity', () => {
  it('uses the working project name without coupling it to the future brand', () => {
    expect(DEFAULT_PROJECT_FILE_NAME).toBe(`Untitled${PROJECT_FILE_SUFFIX}`);
    expect(ensureProjectFileName('Poster')).toBe(`Poster${PROJECT_FILE_SUFFIX}`);
    expect(ensureProjectFileName('Poster.studio')).toBe('Poster.studio');
    expect(ensureProjectFileName('Poster.STUDIO')).toBe('Poster.STUDIO');
    expect(ensureProjectFileName('Poster.json')).toBe('Poster.studio');
    expect(ensureProjectFileName('  ')).toBe(`Untitled${PROJECT_FILE_SUFFIX}`);
  });
});
