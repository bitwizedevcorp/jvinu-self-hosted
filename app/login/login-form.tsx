"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowRightIcon, LockIcon } from "../components/icons";

export function LoginForm({
  password,
  twoStep = false,
  sso,
  demo = false,
}: {
  password: boolean;
  /** Two-step sign-in is on: the form also asks for the code from the authenticator app. */
  twoStep?: boolean;
  sso: boolean;
  demo?: boolean;
}) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!value || (twoStep && !code) || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(twoStep ? { password: value, code } : { password: value }),
      });
      if (response.ok) {
        router.replace("/dashboard");
        router.refresh();
        return;
      }
      setError(((await response.json().catch(() => ({}))) as { error?: string }).error ?? "Couldn't sign in.");
      setValue("");
      setCode("");
    } catch {
      setError("Couldn't reach the server.");
    } finally {
      setBusy(false);
    }
  }

  async function enterDemo() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/demo", { method: "POST" });
      if (response.ok) {
        router.replace("/dashboard");
        router.refresh();
        return;
      }
      setError(((await response.json().catch(() => ({}))) as { error?: string }).error ?? "Couldn't open the demo.");
    } catch {
      setError("Couldn't reach the server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-8 space-y-4">
      {demo ? (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => void enterDemo()}
            disabled={busy}
            className="primary-action spring flex h-12 w-full items-center justify-center rounded-2xl bg-action px-4 text-[14px] font-semibold text-on-action transition hover:bg-action-hover active:scale-[0.98] disabled:opacity-75"
          >
            Explore the demo
          </button>
          <p className="text-center text-[12px] text-ink-faint">Read-only sample buckets with Delta and Iceberg tables. No sign-up.</p>
          {error && !password ? (
            <p role="alert" className="text-center text-[12.5px] font-medium text-danger">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}

      {sso ? (
        <a
          href="/api/auth/oidc/start"
          className="primary-action spring flex h-12 w-full items-center justify-center rounded-2xl bg-action px-4 text-[14px] font-semibold text-on-action transition hover:bg-action-hover active:scale-[0.98]"
        >
          Continue with single sign-on
        </a>
      ) : null}

      {sso && password ? (
        <div className="flex items-center gap-3 text-[12px] text-ink-faint" aria-hidden="true">
          <span className="h-px flex-1 bg-line" />
          or
          <span className="h-px flex-1 bg-line" />
        </div>
      ) : null}

      {password ? (
        <form onSubmit={submit} className="space-y-2">
          <label htmlFor="password" className="block text-[13px] font-semibold text-ink-muted">
            Admin password
          </label>
          <div className="relative">
            <LockIcon size={17} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-faint" />
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              autoFocus // NOSONAR: focuses the first field of the dialog or form the user just opened
              value={value}
              onChange={(event) => setValue(event.target.value)}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? "password-error" : undefined}
              className="h-12 w-full rounded-2xl border border-line-strong bg-surface-raised dark:bg-canvas/80 pr-3.5 pl-10 text-base text-ink outline-none transition focus:border-accent focus:ring-[3px] focus:ring-accent/15"
            />
          </div>
          {twoStep ? (
            <>
              <label htmlFor="code" className="block pt-1 text-[13px] font-semibold text-ink-muted">
                Code from your authenticator app
              </label>
              <input
                id="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456, or a recovery code"
                maxLength={20}
                value={code}
                onChange={(event) => setCode(event.target.value.trim())}
                className="h-12 w-full rounded-2xl border border-line-strong bg-surface-raised dark:bg-canvas/80 px-3.5 font-mono text-base tracking-[0.12em] text-ink outline-none transition placeholder:font-sans placeholder:tracking-normal placeholder:text-ink-faint focus:border-accent focus:ring-[3px] focus:ring-accent/15"
              />
            </>
          ) : null}
          {error ? (
            <p id="password-error" role="alert" className="text-[12.5px] font-medium text-danger">
              {error}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={busy || !value || (twoStep && !code)}
            className={`spring group mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-2xl px-4 text-[15px] font-semibold transition enabled:active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-95 ${
              sso ? "border border-line-strong bg-surface text-ink enabled:hover:bg-surface-sunken" : "primary-action bg-action text-on-action enabled:hover:bg-action-hover"
            }`}
          >
            {busy ? "Signing in…" : "Sign in"}
            {!busy && <ArrowRightIcon size={17} className="transition-transform group-enabled:group-hover:translate-x-0.5" />}
          </button>
          <details className="mt-4 text-center text-[13px] font-medium text-accent-strong">
            <summary className="cursor-pointer list-none rounded-md py-1 transition hover:text-ink-muted">Forgot your password?</summary>
            <p className="mt-1.5 rounded-xl bg-surface-sunken px-3.5 py-2.5 text-left leading-relaxed text-ink-muted">
              Whoever runs this server can set <code className="font-mono text-ink">JVINU_ADMIN_PASSWORD</code> in its
              environment and restart jvinu. That password always works, and you can choose a new one after signing in.
            </p>
          </details>
        </form>
      ) : null}
    </div>
  );
}
