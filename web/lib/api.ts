import type {
  ApiError as ApiErrorShape,
  CreateDomainInput,
  CreateTestInput,
  CreateTestResponse,
  DomainPublic,
  MeResponse,
  MetaResponse,
  PlanName,
  QuickPresetName,
  QuickTestWarmingResponse,
  RunDetailResponse,
  TestRunPublic,
  Visibility,
} from '@core/types';

export function isWarming(res: unknown): res is QuickTestWarmingResponse {
  return !!res && typeof res === 'object' && (res as { status?: unknown }).status === 'warming';
}

export { type ApiErrorShape };

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message || code || 'Request failed');
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  /** True for the rate-limit / too-many-requests case used by the demo CTA. */
  get isRateLimited(): boolean {
    return this.status === 429 || this.code === 'rate_limited' || this.code === 'RATE_LIMITED';
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  get isConflict(): boolean {
    return this.status === 409;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      credentials: 'same-origin',
      ...init,
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError(0, 'aborted', 'Request cancelled');
    }
    throw new ApiError(0, 'network', 'Network error — is the server running?');
  }

  let data: ApiErrorShape | null = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text) as ApiErrorShape;
    } catch {
      data = { error: 'parse', message: text };
    }
  }

  if (!res.ok) {
    throw new ApiError(
      res.status,
      data?.error ?? 'error',
      data?.message ?? res.statusText,
      data?.details,
    );
  }

  return data as unknown as T;
}

const enc = (id: string): string => encodeURIComponent(id);

export const api = {
  // Public / meta
  health: () => request<{ ok: boolean; version: string; time: string }>('/api/health'),
  meta: () => request<MetaResponse>('/api/meta'),
  me: () => request<MeResponse>('/api/auth/me'),
  loginDev: (body: { email: string; name?: string; code?: string }) =>
    request<MeResponse>('/api/auth/dev', { method: 'POST', body: JSON.stringify(body) }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  patchPlan: (plan: PlanName) =>
    request<MeResponse>('/api/me/plan', { method: 'PATCH', body: JSON.stringify({ plan }) }),

  // Demo (no auth during public mode)
  createDemo: (body?: { visitors?: number; holdSeconds?: number; rampSeconds?: number }) =>
    request<CreateTestResponse>('/api/demo', {
      method: 'POST',
      body: body ? JSON.stringify(body) : '{}',
    }),

  // Domains
  domains: () => request<{ domains: DomainPublic[] }>('/api/domains'),
  createDomain: (input: CreateDomainInput) =>
    request<{ domain: DomainPublic }>('/api/domains', { method: 'POST', body: JSON.stringify(input) }),
  verifyDomain: (id: string) =>
    request<{ domain: DomainPublic }>(`/api/domains/${enc(id)}/verify`, { method: 'POST' }),
  deleteDomain: (id: string) =>
    request<{ ok: boolean }>(`/api/domains/${enc(id)}`, { method: 'DELETE' }),

  // Tokens
  tokens: () => request<{ tokens: ApiToken[] }>('/api/tokens'),
  createToken: (name: string) =>
    request<{ token: string; tokenInfo: ApiToken }>('/api/tokens', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  deleteToken: (id: string) => request<{ ok: boolean }>(`/api/tokens/${enc(id)}`, { method: 'DELETE' }),

  // Runs
  quickTest: (url: string, preset?: QuickPresetName) =>
    request<CreateTestResponse | QuickTestWarmingResponse>('/api/quick-test', {
      method: 'POST',
      body: JSON.stringify(preset ? { url, preset } : { url }),
    }),
  createTest: (input: CreateTestInput) =>
    request<CreateTestResponse>('/api/tests', { method: 'POST', body: JSON.stringify(input) }),
  runs: (limit = 50, signal?: AbortSignal) =>
    request<{ runs: TestRunPublic[] }>(`/api/runs?limit=${limit}`, { signal }),
  run: (id: string, signal?: AbortSignal) =>
    request<RunDetailResponse>(`/api/runs/${enc(id)}`, { signal }),
  runReport: (id: string) => request<{ report: unknown }>(`/api/runs/${enc(id)}/report`),
  abortRun: (id: string) =>
    request<{ run: TestRunPublic }>(`/api/runs/${enc(id)}/abort`, { method: 'POST' }),
  patchRun: (id: string, visibility: Visibility) =>
    request<{ run: TestRunPublic }>(`/api/runs/${enc(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ visibility }),
    }),
  deleteRun: (id: string) => request<{ ok: boolean }>(`/api/runs/${enc(id)}`, { method: 'DELETE' }),
};

export interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt?: string;
}
