import { apiRequest } from "./client";

export const login = (email, password) =>
  apiRequest("/api/auth/login", { method: "POST", body: { email, password }, authRequest: true });
export const logout = () => apiRequest("/api/auth/logout", { method: "POST", authRequest: true });
export const fetchSessionUser = () => apiRequest("/api/auth/me", { authRequest: true });
