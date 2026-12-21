import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { renderReportHTML } from '../../src/report/index.js';
import { sampleReport } from './fixture.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const publicDir = resolve(root, 'public');

const html = renderReportHTML(sampleReport());

mkdirSync(publicDir, { recursive: true });
writeFileSync(resolve(publicDir, 'sample-report.html'), html, 'utf8');
console.log(`wrote ${resolve(publicDir, 'sample-report.html')} (${html.length} bytes)`);

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.setContent(html, { waitUntil: 'load' });
  const shotPath = resolve(publicDir, 'preview-report.png');
  await page.screenshot({ path: shotPath });
  console.log(`wrote ${shotPath}`);
} finally {
  await browser.close();
}
