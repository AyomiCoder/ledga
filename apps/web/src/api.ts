import type { Language, Provider } from './db';

/**
 * The Ledjah API client. Wire format is snake_case and money is integer kobo, same as on the phone.
 * In dev the Vite proxy forwards /v1 to the Go API; in production VITE_API_URL names it.
 */
const BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';

/** Sign-in by SMS code. Off until an SMS provider is set up: then sign-up and sign-in use phone + password. */
export const SMS_ENABLED = import.meta.env.VITE_OTP_ENABLED === 'true';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
  /** No network, or the server could not be reached. */
  get offline() { return this.status === 0; }
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown; token?: string; signal?: AbortSignal } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
      headers: {
        ...(opts.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal,
    });
  } catch {
    throw new ApiError(0, 'offline', "Can't reach Ledjah. Check your internet and try again.");
  }
  const text = await res.text();
  const data = text ? safeJson(text) : null;
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'http_' + res.status, err?.message ?? 'Something went wrong. Try again.');
  }
  return data as T;
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

/* ---------- Shapes the API returns ---------- */

export interface ApiUser { id: string; phone: string; role: string; business_id: string | null; outlet_id: string | null }
export interface ApiBusiness {
  id: string; name: string; provider: Provider; provider_other: string | null; language: Language;
  trial_ends_at: string; days_remaining: number; grace_used: number; created_at: string;
}
export interface ApiDays { trial_ends_at: string; days_remaining: number; in_trial: boolean; in_grace: boolean; limited: boolean }
export interface ApiMe { user: ApiUser; has_password?: boolean; business: ApiBusiness | null; outlet: { id: string } | null; days: ApiDays | null }
export interface ApiBilling {
  days_remaining: number; in_trial: boolean; trial_ends_at: string; grace_used: number; limited: boolean;
  account: { number: string; bank: string; name: string };
  bundles: Array<{ days: number; price_kobo: number }>;
}

/* ---------- Calls ---------- */

export async function requestCode(phone: string) {
  const res = await api<{ sent: boolean; resend_after_seconds: number; dev_code?: string }>('/v1/auth/otp', { body: { phone } });
  // Only a dev API (APP_ENV=dev) sends the code back. Until SMS is set up, read it from the browser console.
  if (res.dev_code) console.info(`[Ledjah dev] SMS code for ${phone}: ${res.dev_code}`);
  return res;
}

export const verifyCode = (phone: string, code: string) =>
  api<{ token: string; user: ApiUser; business: ApiBusiness | null }>('/v1/auth/verify', { body: { phone, code } });

export const getMe = (token: string) => api<ApiMe>('/v1/me', { token });

export const createBusiness = (token: string, b: { name: string; provider: Provider; provider_other?: string; language: Language }) =>
  api<ApiMe>('/v1/business', { token, body: b });

export const getBilling = (token: string) => api<ApiBilling>('/v1/billing', { token });

/** Sign in with phone + password instead of an SMS code. Same answer as verifyCode. */
export const loginWithPassword = (phone: string, password: string) =>
  api<{ token: string; user: ApiUser; business: ApiBusiness | null }>('/v1/auth/login', { body: { phone, password } });

/** New account with phone + password (only while SMS codes are off). */
export const register = (phone: string, password: string) =>
  api<{ token: string; user: ApiUser; business: ApiBusiness | null }>('/v1/auth/register', { body: { phone, password } });

export const setPassword = (token: string, password: string) =>
  api<{ ok: boolean }>('/v1/auth/password', { token, body: { password } });

export const renameBusiness = (token: string, name: string) =>
  api<ApiBusiness>('/v1/business', { token, method: 'PATCH', body: { name } });

export const logout = (token: string) => api<{ ok: boolean }>('/v1/auth/logout', { token, method: 'POST', body: {} });
