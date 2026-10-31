import React, { useState } from "react";
import { LogIn, Moon, Sun } from "lucide-react";
import BrandLockup from "../components/layout/BrandLockup";
import { useAuth } from "../contexts/AuthContext";
import { useTheme } from "../contexts/ThemeContext";
import "./LoginPage.css";

export default function LoginPage() {
  const { signIn, error: sessionError } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  const submit = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await signIn(email, password);
    } catch (e) {
      setError(e.status === 401 ? "That email and password don't match." : e.message || "Couldn't sign in. Try again.");
      setSubmitting(false);
    }
  };

  const message = error || sessionError;

  return (
    <main className="login">
      <button type="button" className="login__theme" onClick={toggleTheme} title="Toggle light / dark" aria-label="Toggle light / dark">
        {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
      </button>
      <form className="login__card" onSubmit={submit}>
        <BrandLockup />
        <div className="login__heading">
          <h1>Sign in to Dispatch</h1>
          <p>Use the account your administrator gave you.</p>
        </div>
        {message && <div className="login__error" role="alert">{message}</div>}
        <label className="login__field">
          <span>Email</span>
          <input type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="login__field">
          <span>Password</span>
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <button type="submit" className="login__submit" disabled={submitting}>
          <LogIn size={15} aria-hidden="true" /> {submitting ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
