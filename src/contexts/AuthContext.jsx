import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useMemo,
} from "react";

import { api } from "../lib/api";

const AuthContext = createContext(null);

export const useAuth = () => useContext(AuthContext);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function clearStoredSession() {
  try {
    localStorage.removeItem("token");
    localStorage.removeItem("refresh_token");
  } catch (_) {}
  delete api.defaults.headers.common["Authorization"];
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  // Derived, so it can never disagree with `user`.
  const isAdmin = useMemo(() => user?.role === "admin", [user]);

  // Load the current user. ONLY a 401 means "not logged in". Timeouts, 503s
  // and network errors (Render cold start, DB blip) keep the existing session
  // and are retried a couple of times.
  const refresh = useCallback(async () => {
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const { data } = await api.get("/auth/me");
          setUser(data);
          return;
        } catch (err) {
          if (err.response?.status === 401) {
            setUser(null);
            return;
          }
          if (attempt < 2) await sleep(1500 * (attempt + 1));
        }
      }
      // Still unreachable: leave `user` as-is rather than logging out.
    } finally {
      setLoading(false);
    }
  }, []);

  // On app load, restore the session. A refresh token alone is enough: the
  // first /auth/me will 401 and api.js will silently refresh.
  useEffect(() => {
    let token = null;
    let refreshToken = null;
    try {
      token = localStorage.getItem("token");
      refreshToken = localStorage.getItem("refresh_token");
    } catch (_) {}

    if (!token && !refreshToken) {
      setLoading(false);
      return;
    }
    if (token) {
      api.defaults.headers.common["Authorization"] = `Bearer ${token}`;
    }
    refresh();
  }, [refresh]);

  // api.js dispatches this only when /auth/refresh itself answered 401.
  useEffect(() => {
    const handleLoggedOut = () => setUser(null);
    window.addEventListener("auth:logged-out", handleLoggedOut);
    return () => window.removeEventListener("auth:logged-out", handleLoggedOut);
  }, []);

  // Keep tabs in sync: another tab logging out/in or refreshing its token.
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key !== "token") return;
      if (!e.newValue) {
        delete api.defaults.headers.common["Authorization"];
        setUser(null);
      } else {
        api.defaults.headers.common["Authorization"] = `Bearer ${e.newValue}`;
        if (!e.oldValue) refresh(); // logged in elsewhere
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [refresh]);

  // The api.js interceptor stores access + refresh tokens for these three
  // calls, and the response already contains the user - no extra /auth/me.
  const login = async (email, password) => {
    const { data } = await api.post("/auth/login", { email, password });
    setUser(data.user);
    setLoading(false);
    return data;
  };

  const register = async (name, email, password) => {
    const { data } = await api.post("/auth/register", {
      name,
      email,
      password,
      confirm_password: password,
    });
    setUser(data.user);
    setLoading(false);
    return data;
  };

  // Send the raw Google credential; the backend verifies it with Google.
  const googleLogin = async (credential) => {
    const { data } = await api.post("/auth/google-login", { credential });
    setUser(data.user);
    setLoading(false);
    return data;
  };

  const logout = async () => {
    try {
      // The request interceptor attaches the stored refresh token so the
      // server can revoke it even when the cookie isn't sent.
      await api.post("/auth/logout");
    } catch (_) {}
    clearStoredSession();
    setUser(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAdmin,
        login,
        register,
        googleLogin,
        logout,
        refresh,
        setUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
