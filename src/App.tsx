import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, KeyRound, Lock, X } from "lucide-react";
import { ensureDailyClose, getDashboardStats, getSession, loginWithPin, logout, retryPendingSunat } from "./api";
import { canViewPage, defaultPageFor } from "./permissions";
import { Sidebar } from "./components/Sidebar";
import { Topbar } from "./components/Topbar";
import { Cash } from "./views/Cash";
import { CustomerDisplay } from "./views/CustomerDisplay";
import { Customers } from "./views/Customers";
import { Dashboard } from "./views/Dashboard";
import { ImportPage } from "./views/ImportPage";
import { Inventory } from "./views/Inventory";
import { MyDailyInventory } from "./views/MyDailyInventory";
import { Login } from "./views/Login";
import { Pos } from "./views/Pos";
import { Products } from "./views/Products";
import { Purchases } from "./views/Purchases";
import { Reports } from "./views/Reports";
import { Sales } from "./views/Sales";
import { SettingsPage } from "./views/Settings";
import type { PageKey, UserInfo } from "./types";

function App() {
  const isCustomerDisplay = new URLSearchParams(window.location.search).get("customer") === "1";
  const [page, setPage] = useState<PageKey>("dashboard");
  const [refreshKey, setRefreshKey] = useState(0);
  const [reviewCount, setReviewCount] = useState(0);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [hasProducts, setHasProducts] = useState(false);
  const [user, setUser] = useState<UserInfo | null>(null);
  const [checkingSession, setCheckingSession] = useState(!isCustomerDisplay);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [dailyNotice, setDailyNotice] = useState<string | null>(null);
  const dailyCloseRan = useRef(false);

  const refreshSession = useCallback(() => {
    getSession()
      .then((current) => {
        setUser(current);
        if (current) {
          setPage(defaultPageFor(current));
        }
      })
      .catch((reason: unknown) => {
        setSessionError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => setCheckingSession(false));
  }, []);

  useEffect(() => {
    if (!isCustomerDisplay) {
      refreshSession();
    }
  }, [isCustomerDisplay, refreshSession]);

  // Bloqueo por inactividad: 10 minutos sin uso cierran la sesión
  // (la caja puede quedar en manos de otro en un minimarket).
  useEffect(() => {
    if (!user) return;
    let timer = 0;
    const reset = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void logout()
          .catch(() => undefined)
          .finally(() => {
            setUser(null);
            dailyCloseRan.current = false;
            setDailyNotice(null);
          });
      }, 10 * 60 * 1000);
    };
    const events = ["mousemove", "mousedown", "keydown", "touchstart"];
    events.forEach((name) => window.addEventListener(name, reset, { passive: true }));
    reset();
    return () => {
      window.clearTimeout(timer);
      events.forEach((name) => window.removeEventListener(name, reset));
    };
  }, [user]);

  // Cierre del día automático: una vez por sesión genera el inventario de
  // ayer si falta y crea el respaldo diario si hoy aún no hay uno.
  useEffect(() => {
    if (!user || dailyCloseRan.current) return;
    dailyCloseRan.current = true;
    ensureDailyClose()
      .then((result) => {
        const parts: string[] = [];
        if (result.generatedDate) {
          parts.push(`Se generó el inventario diario del ${result.generatedDate}.`);
        }
        if (result.backupCreated) {
          parts.push(`Respaldo automático creado (${result.backupFile ?? "hoy"}).`);
        }
        if (parts.length > 0) {
          setDailyNotice(parts.join(" "));
          setRefreshKey((value) => value + 1);
        }
      })
      .catch(() => undefined);
    // Reintentos SUNAT pendientes (comprobantes y notas de crédito).
    retryPendingSunat()
      .then((retry) => {
        if (retry.accepted > 0) {
          setDailyNotice((prev) =>
            prev
              ? `${prev} SUNAT: ${retry.accepted} documento(s) aceptado(s) al reintentar.`
              : `SUNAT: ${retry.accepted} documento(s) aceptado(s) al reintentar pendientes.`,
          );
        }
      })
      .catch(() => undefined);
  }, [user]);

  useEffect(() => {
    if (!user) return;
    getDashboardStats()
      .then((stats) => {
        setReviewCount(stats.reviewRequired);
        setHasProducts(stats.products > 0);
      })
      .catch(() => {
        // La página de resumen muestra el error detallado si la base no responde.
      });
  }, [refreshKey, user]);

  function handleImported() {
    setRefreshKey((value) => value + 1);
  }

  async function handleLogout() {
    try {
      await logout();
    } catch {
      // Igual cerramos la vista local.
    }
    setUser(null);
    dailyCloseRan.current = false;
    setDailyNotice(null);
  }

  if (isCustomerDisplay) {
    return <CustomerDisplay />;
  }

  if (checkingSession) {
    return (
      <div className="login-shell">
        <p className="login-subtitle">Verificando sesión…</p>
      </div>
    );
  }

  if (!user) {
    return (
      <>
        {sessionError ? (
          <div className="inline-alert" style={{ margin: 16 }}>
            <AlertTriangle size={16} />
            <span>{sessionError}</span>
          </div>
        ) : null}
        <Login
          onLoggedIn={(current) => {
            setUser(current);
            setPage(defaultPageFor(current));
          }}
        />
      </>
    );
  }

  const currentUser = user;

  function content() {
    // Con contraseña por cambiar, solo se muestra Configuración.
    if (currentUser.mustChangePassword) {
      return <SettingsPage user={currentUser} onPasswordChanged={refreshSession} />;
    }
    // Vista bloqueada para el rol: se solicita acceso con PIN de supervisor.
    if (!canViewPage(currentUser, page)) {
      return (
        <BlockedView
          page={page}
          userName={currentUser.fullName}
          onUnlocked={(supervisor) => {
            setUser(supervisor);
            setRefreshKey((value) => value + 1);
          }}
        />
      );
    }
    switch (page) {
      case "dashboard":
        return <Dashboard onNavigate={setPage} refreshKey={refreshKey} />;
      case "products":
        return <Products onNavigate={setPage} refreshKey={refreshKey} />;
      case "inventory":
        return <Inventory />;
      case "myInventory":
        return <MyDailyInventory user={currentUser} />;
      case "pos":
        return <Pos onNavigate={setPage} user={currentUser} />;
      case "sales":
        return <Sales onNavigate={setPage} refreshKey={refreshKey} user={currentUser} />;
      case "purchases":
        return <Purchases />;
      case "customers":
        return <Customers />;
      case "cash":
        return <Cash />;
      case "reports":
        return <Reports />;
      case "settings":
        return <SettingsPage user={currentUser} onPasswordChanged={refreshSession} />;
      case "import":
        return <ImportPage onImported={handleImported} hasProducts={hasProducts} />;
      default:
        return <Dashboard onNavigate={setPage} refreshKey={refreshKey} />;
    }
  }

  return (
    <div className="app-shell">
      <Sidebar
        active={page}
        onNavigate={setPage}
        reviewCount={reviewCount}
        user={user}
        open={mobileNavOpen}
        onClose={() => setMobileNavOpen(false)}
      />
      <div className="app-main">
        <Topbar
          page={page}
          onNavigate={(target) => {
            setPage(target);
            setMobileNavOpen(false);
          }}
          user={user}
          onLogout={() => void handleLogout()}
          onMenuClick={() => setMobileNavOpen(true)}
        />
        {user.mustChangePassword ? (
          <div className="daily-close-banner warn">
            <AlertTriangle size={16} />
            <span>Debes cambiar tu contraseña para continuar.</span>
          </div>
        ) : null}
        {dailyNotice ? (
          <div className="daily-close-banner">
            <CheckCircle2 size={16} />
            <span>{dailyNotice}</span>
            <button type="button" className="ghost-button tiny" onClick={() => setDailyNotice(null)} aria-label="Cerrar aviso">
              <X size={14} />
            </button>
          </div>
        ) : null}
        <main className="content">{content()}</main>
      </div>
    </div>
  );
}

function BlockedView({
  page,
  userName,
  onUnlocked,
}: {
  page: PageKey;
  userName: string;
  onUnlocked: (supervisor: UserInfo) => void;
}) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleUnlock(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const supervisor = await loginWithPin(pin.trim());
      onUnlocked(supervisor);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page-stack">
      <section className="card blocked-view-card">
        <div className="blocked-view-icon">
          <Lock size={30} />
        </div>
        <h2>Vista restringida</h2>
        <p>
          Estás operando como <strong>{userName}</strong> y tu rol (Cajero) no tiene acceso a esta
          sección. Si necesitas entrar, pídele a un <strong>Dueño o Administrador</strong> que
          ingrese su PIN de supervisor: la sesión pasará a su usuario hasta que cierre sesión.
        </p>
        <p className="blocked-view-page">Sección solicitada: <strong>{page}</strong></p>
        {error ? (
          <div className="inline-alert">
            <AlertTriangle size={16} />
            <span>{error}</span>
          </div>
        ) : null}
        <form className="blocked-pin-form" onSubmit={(event) => void handleUnlock(event)}>
          <label className="field">
            <span>PIN de supervisor</span>
            <div className="input-with-icon">
              <KeyRound size={16} />
              <input
                autoFocus
                type="password"
                inputMode="numeric"
                value={pin}
                onChange={(event) => setPin(event.target.value)}
                placeholder="PIN numérico"
                autoComplete="off"
              />
            </div>
          </label>
          <button type="submit" className="primary-button" disabled={busy || pin.trim().length < 4}>
            {busy ? "Verificando…" : "Desbloquear con PIN"}
          </button>
        </form>
      </section>
    </div>
  );
}

export default App;
