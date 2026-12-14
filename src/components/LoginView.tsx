"use client";

import { useEffect, useState } from "react";
import { KeyRound, Lock, UtensilsCrossed } from "lucide-react";
import { ThemeToggle } from "./ThemeToggle";
import { IcpFooter } from "./IcpFooter";

interface LoginViewProps {
  initialUsername?: string;
  initialToken?: string;
  redirectTo?: string;
  icpBeian?: string;
}

export function LoginView({
  initialUsername = "",
  initialToken = "",
  redirectTo = "/",
  icpBeian,
}: LoginViewProps) {
  const [username, setUsername] = useState(initialUsername);
  const [token, setToken] = useState(initialToken);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function performLogin(u: string, t: string) {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: u, token: t }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "用户名或 Token 错误");
        setLoading(false);
        return;
      }
      window.location.href = redirectTo || "/";
    } catch {
      setError("网络错误");
      setLoading(false);
    }
  }

  useEffect(() => {
    if (initialUsername && initialToken) {
      performLogin(initialUsername, initialToken);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!username.trim() || !token.trim()) {
      setError("请输入用户名和 Token");
      return;
    }
    performLogin(username, token);
  }

  return (
    <div className="min-h-dvh flex flex-col items-center justify-center p-5 relative">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>
      <div className="m3-card-elevated w-full max-w-sm p-6 sm:p-8 animate-pop-in">
        <div className="flex flex-col items-center text-center mb-6">
          <div
            className="w-14 h-14 rounded-2xl flex items-center justify-center mb-3"
            style={{
              backgroundColor: "var(--md-primary-container)",
              color: "var(--md-on-primary-container)",
            }}
          >
            <UtensilsCrossed className="w-7 h-7" />
          </div>
          <h1 className="text-xl font-bold tracking-tight">今天吃什么</h1>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <input
            type="text"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="用户名"
            className="m3-input w-full px-4 py-3 text-sm"
          />

          <div className="relative">
            <input
              type="password"
              autoComplete="current-password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Token"
              className="m3-input w-full pl-4 pr-10 py-3 text-sm"
            />
            <KeyRound
              className="w-4 h-4 absolute right-3.5 top-1/2 -translate-y-1/2"
              style={{ color: "var(--md-outline)" }}
            />
          </div>

          {error && (
            <div
              className="rounded-2xl px-3.5 py-2.5 text-xs font-medium"
              style={{
                backgroundColor: "var(--md-error-container)",
                color: "var(--md-on-error-container)",
              }}
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="m3-btn-filled w-full py-3 text-sm flex items-center justify-center gap-2 cursor-pointer"
          >
            <Lock className="w-4 h-4" />
            {loading ? "验证中..." : "登录"}
          </button>
        </form>
      </div>
      <IcpFooter beian={icpBeian} className="mt-6" />
    </div>
  );
}
