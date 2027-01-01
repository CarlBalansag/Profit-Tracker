import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const SRC = path.resolve(import.meta.dirname, '../..');
const cssFiles = fs
  .readdirSync(SRC, { recursive: true })
  .map(String)
  .filter((file) => file.endsWith('.css'));

const fontLinks = () => document.querySelectorAll('link[href*="family=Archivo"]');

describe('landing font', () => {
  beforeEach(() => {
    vi.resetModules();
    fontLinks().forEach((link) => link.remove());
  });

  // A page that loads late waits for its styles. An @import from another site
  // that fails (ad blocker, strict network) fails the styles, and then the whole
  // page. index.css is safe: the browser loads it with index.html.
  it('no late-loaded stylesheet imports from another site', () => {
    expect(cssFiles.length).toBeGreaterThan(1);
    const remote = cssFiles.filter(
      (file) =>
        file !== 'index.css' &&
        /@import\s+(url\()?\s*['"]?(https?:)?\/\//.test(fs.readFileSync(path.join(SRC, file), 'utf8'))
    );
    expect(remote).toEqual([]);
  });

  it('adds the font on its own, once', async () => {
    const { loadLandingFont } = await import('./landingFont');
    loadLandingFont();
    loadLandingFont();
    expect(fontLinks()).toHaveLength(1);
    expect(fontLinks()[0].rel).toBe('stylesheet');
  });

  it('the landing page asks for it', async () => {
    await import('../../pages/Landing.jsx');
    expect(fontLinks()).toHaveLength(1);
  });
});
