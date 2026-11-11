import axios from "axios";
import { toast } from "sonner";

const BACKEND_URL =
  process.env.REACT_APP_BACKEND_URL || "https://shopverse-1-la3b.onrender.com";

export const API = `${BACKEND_URL}/api`;

const NORMAL_TIMEOUT = 15000;
const COLD_START_TIMEOUT = 60000;

const TOKEN_KEY = "token";
const REFRESH_KEY = "refresh_token";

export const api = axios.create({
  baseURL: API,
  withCredentials: true,
  timeout: NORMAL_TIMEOUT,
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readStorage(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeStorage(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch { /* storage blocked (private mode) - session lives in memory only */ }
}

// Restore token on page load
const initialToken = readStorage(TOKEN_KEY);
if (initialToken) {
  api.defaults.headers.common["Authorization"] = `Bearer ${initialToken}`;
}

let wakingToastShown = false;

const NO_REFRESH_PATHS = ["/auth/refresh", "/auth/login", "/auth/register", "/auth/google-login"];
function isAuthPath(url = "") {
  return NO_REFRESH_PATHS.some((p) => url.includes(p));
}

/** Save tokens from any auth response (login, register, google, refresh). */
function storeSession(data) {
  if (!data) return;
  if (data.access_token) {
    writeStorage(TOKEN_KEY, data.access_token);
    api.defaults.headers.common["Authorization"] = `Bearer ${data.access_token}`;
  }
  // Fallback for browsers that block the cross-site refresh cookie
  // (Safari ITP, Brave, Chrome third-party-cookie blocking).
  if (data.refresh_token) writeStorage(REFRESH_KEY, data.refresh_token);
}

function clearSession() {
  writeStorage(TOKEN_KEY, null);
  writeStorage(REFRESH_KEY, null);
  delete api.defaults.headers.common["Authorization"];
}

/** Only called when the session is confirmed dead (refresh answered 401). */
function announceLoggedOut() {
  clearSession();
  window.dispatchEvent(new Event("auth:logged-out"));
}

/**
 * Exchange the refresh token for a new pair.
 *  - 401           -> session is dead: throw, caller logs out.
 *  - timeout/5xx/503/network -> NOT a dead session: retry (cold starts take
 *    30-60s), and if still failing throw WITHOUT logging out.
 */
async function refreshAccessToken() {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    const sent = readStorage(REFRESH_KEY);
    try {
      const { data } = await axios.post(
        `${API}/auth/refresh`,
        sent ? { refresh_token: sent } : {},
        { withCredentials: true, timeout: attempt === 0 ? NORMAL_TIMEOUT : COLD_START_TIMEOUT }
      );
      storeSession(data);
      return data.access_token;
    } catch (e) {
      lastErr = e;
      if (e.response?.status === 401) {
        // Another tab may have rotated the token while we were in flight.
        const current = readStorage(REFRESH_KEY);
        if (current && current !== sent) continue;
        throw e;
      }
      await sleep(1500 * (attempt + 1));
    }
  }
  throw lastErr;
}

let refreshPromise = null;
function refreshOnce() {
  if (!refreshPromise) {
    refreshPromise = refreshAccessToken().finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
}

// Logout must reach the server with the refresh token even when the cookie
// isn't sent (cross-site blocking), or the token stays valid for 7 days.
api.interceptors.request.use((config) => {
  if ((config.url || "").includes("/auth/logout")) {
    const rt = readStorage(REFRESH_KEY);
    if (rt && !config.data) config.data = { refresh_token: rt };
  }
  return config;
});

api.interceptors.response.use(
  (response) => {
    const url = response.config?.url || "";
    if (isAuthPath(url) && response.data?.access_token) storeSession(response.data);
    if (url.includes("/auth/logout")) clearSession();
    return response;
  },
  async (error) => {
    const config = error.config;
    const url = config?.url || "";

    if (error.response?.status === 401 && config) {
      // Wrong password etc. is just an error for the form to show.
      if (isAuthPath(url)) return Promise.reject(error);

      if (config._retriedAfterRefresh) {
        // Fresh token still rejected -> genuinely invalid session.
        announceLoggedOut();
        return Promise.reject(error);
      }

      // Another request already refreshed while this one was in flight:
      // just retry with the current token instead of refreshing again.
      const currentAuth = api.defaults.headers.common["Authorization"];
      const sentAuth = config.headers?.Authorization || config.headers?.authorization;
      if (currentAuth && sentAuth && currentAuth !== sentAuth && !refreshPromise) {
        config._retriedAfterRefresh = true;
        config.headers.Authorization = currentAuth;
        return api(config);
      }

      try {
        const newToken = await refreshOnce();
        config._retriedAfterRefresh = true;
        config.headers.Authorization = `Bearer ${newToken}`; // the key fix
        return api(config);
      } catch (refreshError) {
        if (refreshError.response?.status === 401) {
          announceLoggedOut();
        }
        // Timeout / 503 / network: keep the session, surface the original error.
        return Promise.reject(error);
      }
    }

    const looksLikeNoResponse =
      !error.response && (error.code === "ECONNABORTED" || error.message === "Network Error");

    if (config && looksLikeNoResponse && !config._coldStartRetry) {
      config._coldStartRetry = true;
      config.timeout = COLD_START_TIMEOUT;

      if (!wakingToastShown) {
        wakingToastShown = true;
        toast.info("Waking up the server — this can take up to a minute after inactivity.");
        setTimeout(() => { wakingToastShown = false; }, COLD_START_TIMEOUT);
      }
      return api(config);
    }

    return Promise.reject(error);
  }
);

export function formatApiErrorDetail(detail) {
  if (detail == null) return "Something went wrong.";
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((e) => (e && typeof e.msg === "string" ? e.msg : JSON.stringify(e)))
      .join(" ");
  }
  if (detail && typeof detail.msg === "string") return detail.msg;
  return String(detail);
}

export function productImage(images) {
  const first = (images && images[0]) || "";
  if (!first) {
    return "https://images.unsplash.com/photo-1620916566398-39f1143ab7be?q=80&w=800";
  }
  if (first.startsWith("http")) return first;
  if (first.startsWith("/uploads/")) return `${BACKEND_URL}${first}`;
  return `${BACKEND_URL}/uploads/${first}`;
}

export const INR = (n) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(n || 0);

export function unwrapList(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.items)) return data.items;
  return [];
}
