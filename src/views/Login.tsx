import { useState } from "react";
import { AlertTriangle, Lock, Store, User } from "lucide-react";
import { login } from "../api";
import type { UserInfo } from "../types";

type LoginProps = {
  onLoggedIn: (user: UserInfo) => void;
};

export function Login({ onLoggedIn }: LoginProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const user = await login(username.trim(), password);
      onLoggedIn(user);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-shell">
      <form className="login-card" onSubmit={(event) => void handleSubmit(event)}>
        <div className="login-brand">
          <div className="brand-mark large">
            <Store size={26} strokeWidth={2.2} />
          </div>
          <div>
            <h1>Fabamarket</h1>
            <p>Sistema de gestión comercial</p>
          </div>
        </div>

        <h2>Iniciar sesión</h2>
        <p className="login-subtitle">Ingresa con tu usuario para abrir la caja y operar el punto de venta.</p>

        {error ? (
          <div className="inline-alert">
            <AlertTriangle size={16} />
            <span>{error}</span>
          </div>
        ) : null}

        <label className="field">
          <span>Usuario</span>
          <div className="input-with-icon">
            <User size={16} />
            <input
              autoFocus
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder="admin"
              autoComplete="username"
            />
          </div>
        </label>

        <label className="field">
          <span>Contraseña</span>
          <div className="input-with-icon">
            <Lock size={16} />
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="••••••••"
              autoComplete="current-password"
            />
          </div>
        </label>

        <button type="submit" className="primary-button login-submit" disabled={busy}>
          {busy ? "Ingresando…" : "Ingresar"}
        </button>

        <p className="login-hint">Usuario inicial: <strong>admin</strong> · Cambia la contraseña al primer ingreso.</p>
      </form>
    </div>
  );
}
