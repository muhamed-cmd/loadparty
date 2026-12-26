import { BRAND } from '../core/brand.js';
import type { JobSpec } from '../core/types.js';

export function approvedGet(url: string, method: string, target: string): boolean {
  try {
    const u = new URL(url);
    return method === 'GET' && ['http:', 'https:'].includes(u.protocol)
      && !u.username && !u.password && u.origin === new URL(target).origin;
  } catch { return false; }
}

export function publicUrl(raw: string): string {
  try {
    const url = new URL(raw);
    return ['https:', 'http:'].includes(url.protocol) ? url.origin + url.pathname : '';
  } catch { return ''; }
}

export function runHeaders(job: Pick<JobSpec,'runId'>): Record<string,string> {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(job.runId)) throw new Error('Invalid run reference.');
  return {'user-agent': BRAND.botUa, 'x-loadparty-run': job.runId};
}

export function isLoopbackHost(host: string): boolean {
  return ['localhost', '::1', '[::1]'].includes(host) || /^127(?:\.\d{1,3}){3}$/.test(host);
}

export function requireIsolation(job: JobSpec): void {
  const u = new URL(job.targetUrl);
  if (!approvedGet(job.targetUrl, 'GET', job.targetUrl) || u.search || u.hash) throw new Error('Use an HTTP(S) URL without queries, fragments or credentials.');
  if (isLoopbackHost(u.hostname) && job.allowPrivateTargets) return;
  if (job.allowPrivateTargets || process.env.LOADPARTY_ISOLATION_ATTESTED !== '1') {
    throw new Error('External work requires a separately isolated, attested worker and public target checks.');
  }
}
