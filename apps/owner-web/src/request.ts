import type { ApiError } from '@salon/contracts';

export class RequestError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export async function request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api' + path, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', signal,
    headers: { 'Content-Type': 'application/json', ...(body === undefined ? {} : { 'X-Merchant-Session': 'cookie' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const value = await response.json();
  if (!response.ok) {
    const error = value as ApiError;
    throw new RequestError(response.status, error.code, error.message || '请求失败，请重试');
  }
  return value as T;
}
