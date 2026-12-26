import { describe, expect, it } from 'vitest';
import { renderReportHTML } from '../../src/report/index.js';
import { makeReport, sampleReport } from './fixture.js';
import type { RunReport } from '../../src/core/types.js';

function html(report: RunReport, opts: Parameters<typeof renderReportHTML>[1] = {}): string {
  return renderReportHTML(report, opts);
}

describe('report renderer', () => {
  it('renders a complete standalone HTML document', () => {
    const out = html(sampleReport());
    expect(out).toMatch(/^<!doctype html>/i);
    expect(out).toContain('<title>');
    expect(out).toContain('<style>');
    expect(out).toContain('</html>');
    expect(out).toContain('LoadParty');
  });

  it('shows the caveats verdict and headline for the sample', () => {
    const out = html(sampleReport());
    expect(out).toContain('PASS WITH CAVEATS');
    expect(out).toContain('Your site held at 40 visitors');
    expect(out).toContain('a few things need attention');
  });

  it('exposes the headline metrics', () => {
    const out = html(sampleReport());
    expect(out).toContain('168');
    expect(out).toContain('9,842');
    expect(out).toContain('1.8%');
    expect(out).toContain('40/40');
    expect(out).toContain('1.28');
  });

  it('renders finding titles and the copy-paste prompt', () => {
    const out = html(sampleReport());
    expect(out).toContain('Stop');
    expect(out).toContain('/api/availability');
    expect(out).toContain('Paste into Cursor / Claude Code');
    expect(out).toContain('Review the recorded endpoint failures');
    expect(out).toContain('data-copy-src');
  });

  it('escapes dynamic strings (XSS-safe)', () => {
    const evil = makeReport({
      run: { host: '<script>alert(1)</script>', label: '<img src=x onerror=alert(2)>' },
      findings: [
        {
          id: 'x', severity: 'high', category: 'api',
          title: '<script>alert(3)</script>', body: '<b>injected</b>',
          evidence: ['"><svg onload=alert(4)>'], fix: '<iframe>', prompt: '</div><script>alert(5)</script>',
          expected: '<script>', effort: '<a>', owner: '<b>',
        },
      ],
    });
    const out = html(evil);
    expect(out).not.toContain('<script>alert(1)</script>');
    expect(out).not.toContain('<img src=x onerror=alert(2)>');
    expect(out).not.toContain('<script>alert(3)</script>');
    expect(out).not.toContain('<b>injected</b>');
    expect(out).not.toContain('<svg onload=alert(4)>');
    expect(out).not.toContain('<iframe>');
    expect(out).not.toContain('</div><script>alert(5)</script>');
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(out).toContain('&lt;svg onload=alert(4)&gt;');
  });

  it('never emits undefined, NaN or [object Object]', () => {
    const out = html(sampleReport());
    expect(out).not.toContain('undefined');
    expect(out).not.toContain('NaN');
    expect(out).not.toContain('[object Object]');
    expect(out).not.toContain('[object');
  });

  it('shows a positive empty state when there are no findings', () => {
    const out = html(makeReport({ findings: [],run:{verdict:'pass'} }));
    expect(out).toContain('No launch-blocking issues found');
  });

  it('marks aborted runs with an abort indicator', () => {
    const out = html(makeReport({ run: { aborted: true, abortReason: 'error rate exceeded threshold' }, findings: [] }));
    expect(out).toContain('Aborted');
    expect(out).toContain('error rate exceeded threshold');
  });

  it('handles an empty time series gracefully', () => {
    const out = html(makeReport({ timeSeries: [] }));
    expect(out).toContain('Not enough data for a curve');
  });

  it('labels desktop explicitly when mobile is missing', () => {
    const out = html(
      makeReport({
        summary: { lcpMobile: null },
        devices: { mobile: { sessions: 0 } },
      }),
    );
    expect(out).toContain('Desktop LCP');
    expect(out).toContain('mobile LCP <b>unavailable</b>');
  });

  it('hides the share button in local mode and when no share URL', () => {
    expect(html(sampleReport(), { local: true })).not.toContain('Share</button>');
    expect(html(sampleReport(), {})).not.toContain('Share</button>');
    expect(html(sampleReport(), { shareUrl: 'https://loadparty.dev/r/abc' })).toContain('Share</button>');
  });

  it('shows the sample chip for a sample run', () => {
    expect(html(sampleReport())).toContain('Sample report · illustrative data');
  });

  it('shows a demo chip for demo runs', () => {
    const out = html(makeReport({ run: { id: 'demo-1', label: '', isDemo: true } }));
    expect(out).toContain('Demo run · our demo site');
  });

  it('shows a sandbox chip for sandbox runs', () => {
    const out = html(makeReport({ run: { id: 'sandbox-1', label: '', sandbox: true } }));
    expect(out).toContain('Sandbox run');
  });
});
