import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { fetchSessionUser, login, logout } from "../api/auth";
import { setSessionLostHandler } from "../api/client";
import { claimUserData, clearUserData } from "../auth/userData";
import { discardTabWindow, isTabWindow } from "../windows/tabWindows";

// Who is signed in, for this window and every window taken out of it. The cookie
// is shared by all of them; this channel tells them when it changes.
const CHANNEL = "widispatch.session";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [state, setState] = useState({ status: "loading", user: null, error: null });
  const userRef = useRef(null);
  const channelRef = useRef(null);

  const leave = useCallback(() => {
    // Page state holds records, so only a full reload really drops it. A taken-out
    // window has no page to go back to: it closes, and shows the login if it can't.
    if (isTabWindow()) discardTabWindow();
    window.location.reload();
  }, []);

  const enter = useCallback(async (user) => {
    const cleared = await claimUserData(user.id);
    if (cleared && isTabWindow()) {
      // This window was opened for someone else's session.
      discardTabWindow();
    }
    userRef.current = user;
    setState({ status: "authenticated", user, error: null });
  }, []);

  const endSession = useCallback(async () => {
    if (!userRef.current) return;
    userRef.current = null;
    await clearUserData();
    channelRef.current?.postMessage({ type: "signed-out" });
    leave();
  }, [leave]);

  useEffect(() => {
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL) : null;
    channelRef.current = channel;
    if (channel) {
      channel.onmessage = ({ data }) => {
        if (data.type === "signed-out" && userRef.current) {
          userRef.current = null;
          leave();
        } else if (data.type === "signed-in" && userRef.current?.id !== data.userId) {
          // Signed out here, or someone else signed in: start from the new session.
          leave();
        }
      };
    }
    return () => channel?.close();
  }, [leave]);

  useEffect(() => {
    setSessionLostHandler(endSession);
    return () => setSessionLostHandler(null);
  }, [endSession]);

  // Refreshes role and scope on every load.
  useEffect(() => {
    let alive = true;
    fetchSessionUser()
      .then(({ user }) => alive && enter(user))
      .catch((error) => {
        if (!alive) return;
        if (error.status === 401) setState({ status: "anonymous", user: null, error: null });
        else setState({ status: "anonymous", user: null, error: "WIDispatch can't reach the server right now." });
      });
    return () => { alive = false; };
  }, [enter]);

  const signIn = useCallback(async (email, password) => {
    const { user } = await login(email, password);
    await enter(user);
    channelRef.current?.postMessage({ type: "signed-in", userId: user.id });
  }, [enter]);

  const signOut = useCallback(async () => {
    try {
      await logout();
    } catch (error) {
      // Already gone is what we wanted; any other failure leaves a live session.
      if (error.status !== 401) throw error;
    }
    await endSession();
  }, [endSession]);

  const value = useMemo(() => ({ ...state, signIn, signOut }), [state, signIn, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
