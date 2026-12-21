import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { renderReportHTML } from '../../src/report/index.js';
import { sampleReport } from './fixture.js';

const HTML = renderReportHTML(sampleReport());

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function newPage(width: number, height: number): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage({ viewport: { width, height } });
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  await page.setContent(HTML, { waitUntil: 'load' });
  return { page, errors };
}

async function hasOverflow(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth > doc.clientWidth + 1 || document.body.scrollWidth > document.body.clientWidth + 1;
  });
}

describe('report layout (Playwright)', () => {
  it('renders without console errors or horizontal overflow at 1280', async () => {
    const { page, errors } = await newPage(1280, 900);
    expect(errors).toEqual([]);
    expect(await hasOverflow(page)).toBe(false);
    await page.close();
  });

  it('renders without console errors or horizontal overflow at 390', async () => {
    const { page, errors } = await newPage(390, 844);
    expect(errors).toEqual([]);
    expect(await hasOverflow(page)).toBe(false);
    await page.close();
  });

  it('shows the key sections', async () => {
    const { page } = await newPage(1280, 900);
    const text = await page.evaluate(() => document.body.textContent ?? '');
    for (const s of [
      'Load curve',
      'What broke',
      'By region',
      'What to fix first',
      'Where the bytes went',
      'Checks',
      'Method & honesty',
      'PASS WITH CAVEATS',
      'Find your own breaking point before launch day.',
    ]) {
      expect(text, `missing section: ${s}`).toContain(s);
    }
    await page.close();
  });

  it('renders an inline SVG chart server-side (no chart JS required)', async () => {
    const { page } = await newPage(1280, 900);
    const count = await page.evaluate(() => document.querySelectorAll('svg.chart').length);
    expect(count).toBeGreaterThanOrEqual(1);
    await page.close();
  });

  it('copy buttons work at 1280', async () => {
    const { page } = await newPage(1280, 900);
    const btn = page.locator('[data-copy-src]').first();
    expect(await btn.count()).toBeGreaterThanOrEqual(1);
    await btn.click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-copy-src]');
      return !!el && /Copied/.test(el.textContent ?? '');
    });
    await page.close();
  });
});
