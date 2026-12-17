import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { BASE_KEY, DEFAULT_API_BASE, normalizeBase, PASS_KEY, setAuthFailureHandler, storedBase } from "./api.ts";

interface AuthValue {
  ready: boolean;
  error: string | null;
  unlock: (passphrase: string, base: string) => string | null;
  lock: () => void;
}

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(() => sessionStorage.getItem(PASS_KEY) !== null && normalizeBase(storedBase()) !== null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setAuthFailureHandler((message) => {
      sessionStorage.removeItem(PASS_KEY);
      setReady(false);
      setError(message);
    });
    return () => setAuthFailureHandler(null);
  }, []);

  const value = useMemo<AuthValue>(
    () => ({
      ready,
      error,
      unlock(passphrase, base) {
        const origin = normalizeBase(base);
        if (!origin) return "接口地址需要是 http 或 https 的站点根地址。";
        const secret = passphrase.trim();
        if (secret.length < 8) return "口令至少 8 个字符。";
        localStorage.setItem(BASE_KEY, origin);
        sessionStorage.setItem(PASS_KEY, secret);
        setError(null);
        setReady(true);
        return null;
      },
      lock() {
        sessionStorage.removeItem(PASS_KEY);
        setReady(false);
        setError(null);
      },
    }),
    [ready, error],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("AuthProvider missing");
  return value;
}

export function UnlockScreen() {
  const { unlock, error } = useAuth();
  const [passphrase, setPassphrase] = useState("");
  const [base, setBase] = useState(storedBase);
  const [localError, setLocalError] = useState<string | null>(null);

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-10">
      <p className="text-sm font-medium tracking-wide text-accent">训记</p>
      <h1 className="mt-2 text-3xl font-semibold">只读记录</h1>
      <p className="mt-2 text-sm text-muted">训练、饮食和身体数据来自已经同步的副本。这里不能改训记里的记录。</p>
      <form
        className="mt-6 grid gap-4 rounded-2xl border border-line bg-surface p-5"
        onSubmit={(event) => {
          event.preventDefault();
          const message = unlock(passphrase, base);
          setLocalError(message);
        }}
      >
        <label className="grid gap-1 text-sm">
          主人口令
          <input
            type="password"
            autoComplete="current-password"
            required
            minLength={8}
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
            className="rounded-xl border border-line bg-bg px-3 py-2"
          />
          <span className="text-muted">只保存在这个标签页里，关闭后需要重新输入。</span>
        </label>
        <label className="grid gap-1 text-sm">
          接口地址
          <input
            type="url"
            required
            placeholder="https://<your-worker-domain>"
            value={base}
            onChange={(event) => setBase(event.target.value)}
            className="rounded-xl border border-line bg-bg px-3 py-2"
          />
          <span className="text-muted">
            {DEFAULT_API_BASE ? `默认 ${DEFAULT_API_BASE}。本地调试可以改成 Worker 的地址。` : "填写 Worker 的 http 或 https 地址。"}
          </span>
        </label>
        {localError || error ? (
          <p role="alert" className="text-sm text-danger">
            {localError || error}
          </p>
        ) : null}
        <button type="submit" className="rounded-xl bg-accent px-4 py-2 font-medium text-accent-ink">
          解锁
        </button>
      </form>
    </main>
  );
}
