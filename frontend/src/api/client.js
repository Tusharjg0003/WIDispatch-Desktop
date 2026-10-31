export const API_BASE = import.meta.env.VITE_API_BASE_URL || "http://localhost:4000";

/**
 * @typedef {Error & {status?: number, code?: string, details?: unknown}} ApiError
 */

// Called when a request finds the session gone (see contexts/AuthContext.jsx).
let onSessionLost = null;
export const setSessionLostHandler = (handler) => {
  onSessionLost = handler;
};

/**
 * Every API call goes through here. `authRequest` marks the auth endpoints,
 * whose 401 is an answer ("not signed in", "wrong password") and not a lost
 * session.
 */
export async function apiRequest(path, options = {}) {
  const { body, headers, authRequest = false, ...requestOptions } = options;
  const response = await fetch(`${API_BASE}${path}`, {
    ...requestOptions,
    credentials: "include",
    headers: body === undefined
      ? headers
      : { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (response.status === 401 && !authRequest) onSessionLost?.();
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error?.message || data?.error || `Request failed (${response.status})`);
    error.status = response.status;
    error.code = data?.error?.code || "REQUEST_FAILED";
    error.details = data?.error?.details;
    throw error;
  }
  return data;
}

export function withQuery(path, values = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  }
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}
