/** Minimal fake of the GCE metadata server + Compute instances API for fleet tests. */
export interface FakeGce {
  status: string;
  calls: { method: string; url: string }[];
  fail?: boolean;
  fetch: typeof fetch;
}

export function fakeGce(initial = 'TERMINATED'): FakeGce {
  const gce: FakeGce = {
    status: initial,
    calls: [],
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      gce.calls.push({ method, url });
      if (url.includes('/service-accounts/default/token')) {
        return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });
      }
      if (url.endsWith('/project/project-id')) return new Response('proj-from-metadata', { status: 200 });
      if (gce.fail) return new Response('{"error":"boom"}', { status: 500 });
      if (method === 'POST' && url.endsWith('/start')) {
        gce.status = 'STAGING';
        return new Response('{"kind":"compute#operation"}', { status: 200 });
      }
      if (method === 'POST' && url.endsWith('/stop')) {
        gce.status = 'STOPPING';
        return new Response('{"kind":"compute#operation"}', { status: 200 });
      }
      return new Response(JSON.stringify({ status: gce.status }), { status: 200 });
    }) as typeof fetch,
  };
  return gce;
}
