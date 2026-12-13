"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Eye,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { ThemeToggle } from "./ThemeToggle";

interface BotAuthorizeCardProps {
  state: "pending" | "expired" | "used" | "rejected" | "invalid";
  username: string;
  region: string;
  role: "admin" | "user";
  ticket?: string;
  csrfToken?: string;
  expiresAt?: string;
}

export function BotAuthorizeCard({
  state,
  username,
  region,
  role,
  ticket,
  csrfToken,
  expiresAt,
}: BotAuthorizeCardProps) {
  const [submitting, setSubmitting] = useState<"approve" | "reject" | null>(
    null
  );
  const [result, setResult] = useState<{
    status: "approved" | "rejected" | "failed";
    message: string;
  } | null>(null);

  async function submitDecision(decision: "approve" | "reject") {
    if (!ticket || !csrfToken || submitting) return;
    setSubmitting(decision);
    try {
      const res = await fetch("/api/bot/authorize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticket, decision, csrfToken }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.status === "approved") {
        setResult({
          status: "approved",
          message:
            data.message ||
            "授权已批准！请回到 QQ 私聊等待机器人自动完成绑定（约 3 秒内）。",
        });
      } else if (res.ok && data.status === "rejected") {
        setResult({
          status: "rejected",
          message: data.message || "已拒绝此次授权请求。",
        });
      } else {
        setResult({
          status: "failed",
          message:
            data.error ||
            data.message ||
            "授权未能完成，请回到 QQ 私聊重新发送 /login。",
        });
      }
    } catch {
      setResult({
        status: "failed",
        message: "网络请求失败，请稍后重试或回到 QQ 私聊重新发送 /login。",
      });
    } finally {
      setSubmitting(null);
    }
  }

  const displayRegion = region && region !== "未设置" ? region : "未设置地区";

  return (
    <div className="min-h-dvh flex items-center justify-center p-4 sm:p-6 relative">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>

      <div className="m3-card-elevated w-full max-w-md p-6 sm:p-7 space-y-5 animate-pop-in">
        <div className="flex flex-col items-center text-center space-y-2">
          <div
            className="w-14 h-14 rounded-2xl flex items-center justify-center"
            style={{
              backgroundColor: "var(--md-primary-container)",
              color: "var(--md-on-primary-container)",
            }}
          >
            <Bot className="w-7 h-7" />
          </div>
          <h1 className="text-xl font-bold tracking-tight">
            QQ 机器人账号授权
          </h1>
          <p
            className="text-xs"
            style={{ color: "var(--md-on-surface-variant)" }}
          >
            今天吃什么 · 仅限私聊发起的一次性授权确认
          </p>
        </div>

        {/* Current logged-in account */}
        <div
          className="rounded-2xl p-3.5 flex items-center justify-between gap-3"
          style={{ backgroundColor: "var(--md-surface-container)" }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center font-bold text-sm shrink-0"
              style={{
                backgroundColor: "var(--md-primary)",
                color: "var(--md-on-primary)",
              }}
            >
              {username.slice(0, 1).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-bold truncate">{username}</span>
                {role === "admin" && (
                  <span
                    className="text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: "var(--md-primary-container)",
                      color: "var(--md-on-primary-container)",
                    }}
                  >
                    管理员
                  </span>
                )}
              </div>
              <div
                className="text-xs truncate"
                style={{ color: "var(--md-on-surface-variant)" }}
              >
                当前网站账号 · {displayRegion}
              </div>
            </div>
          </div>
        </div>

        {result ? (
          <div className="space-y-4">
            <div
              className="rounded-2xl p-4 space-y-2"
              style={
                result.status === "approved"
                  ? {
                      backgroundColor: "var(--md-tertiary-container)",
                      color: "var(--md-on-tertiary-container)",
                    }
                  : result.status === "rejected"
                  ? {
                      backgroundColor: "var(--md-surface-container-high)",
                      color: "var(--md-on-surface)",
                    }
                  : {
                      backgroundColor: "var(--md-error-container)",
                      color: "var(--md-on-error-container)",
                    }
              }
            >
              <div className="flex items-center gap-2 text-sm font-bold">
                {result.status === "approved" ? (
                  <CheckCircle2 className="w-5 h-5 shrink-0" />
                ) : (
                  <XCircle className="w-5 h-5 shrink-0" />
                )}
                <span>
                  {result.status === "approved"
                    ? "授权完成"
                    : result.status === "rejected"
                    ? "已拒绝授权"
                    : "授权失败"}
                </span>
              </div>
              <p className="text-xs leading-relaxed">{result.message}</p>
            </div>
            <Link
              href="/"
              className="m3-btn-outlined w-full py-2.5 text-sm inline-flex items-center justify-center"
            >
              返回今天吃什么首页
            </Link>
          </div>
        ) : state !== "pending" ? (
          <div className="space-y-4">
            <div
              className="rounded-2xl p-4 space-y-1.5"
              style={{
                backgroundColor: "var(--md-error-container)",
                color: "var(--md-on-error-container)",
              }}
            >
              <div className="text-sm font-bold flex items-center gap-1.5">
                <XCircle className="w-4 h-4 shrink-0" />
                {state === "expired"
                  ? "授权链接已过期"
                  : state === "used"
                  ? "授权链接已被使用"
                  : state === "rejected"
                  ? "该授权请求已被拒绝"
                  : "授权链接无效"}
              </div>
              <p className="text-xs leading-relaxed">
                请回到 QQ 机器人私聊窗口重新发送{" "}
                <code className="font-mono font-semibold">/login</code>{" "}
                获取新的授权链接。
              </p>
            </div>
            <Link
              href="/"
              className="m3-btn-outlined w-full py-2.5 text-sm inline-flex items-center justify-center"
            >
              返回今天吃什么首页
            </Link>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Permissions */}
            <div
              className="rounded-2xl p-3.5 space-y-2"
              style={{ backgroundColor: "var(--md-surface-container-low)" }}
            >
              <div className="text-xs font-bold flex items-center gap-1.5">
                <ShieldCheck
                  className="w-4 h-4"
                  style={{ color: "var(--md-primary)" }}
                />
                将授予的房间权限（有效期 30 天，可随时撤销）
              </div>
              <ul
                className="text-xs space-y-1 list-disc pl-5 leading-relaxed"
                style={{ color: "var(--md-on-surface-variant)" }}
              >
                <li>创建组队房间、查看房间实时状态</li>
                <li>加入或退出房间、切换就绪状态（自动带入你的本轮条件缺省值）</li>
                <li>作为房主或管理员时，修改参与大区并推进抽大区、抽饭店、换一家</li>
                <li>不会获得你的网站登录 Cookie 或账号永久凭据</li>
              </ul>
            </div>

            {/* Public group info notice */}
            <div
              className="rounded-2xl p-3.5 space-y-2"
              style={{ backgroundColor: "var(--md-surface-container-low)" }}
            >
              <div className="text-xs font-bold flex items-center gap-1.5">
                <Eye
                  className="w-4 h-4"
                  style={{ color: "var(--md-secondary)" }}
                />
                QQ 群内可见信息
              </div>
              <p
                className="text-xs leading-relaxed"
                style={{ color: "var(--md-on-surface-variant)" }}
              >
                你在房间内的用户名、口味地区、就绪状态、想吃与不吃条件前两项摘要、拉黑店铺数量及是否「只去熟店」，以及房间的抽取结果，会通过机器人发送到所在
                QQ 群。个人拉黑具体名单与用餐历史不会发送。
              </p>
            </div>

            {/* Phishing warning */}
            <div
              className="rounded-2xl p-3.5 flex items-start gap-2 text-xs leading-relaxed"
              style={{
                backgroundColor: "var(--md-error-container)",
                color: "var(--md-on-error-container)",
              }}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <strong>安全提示：</strong>
                请仅批准<strong>你自己刚刚在 QQ 机器人私聊中发送 /login</strong>
                发起的请求。若链接来自他人转发或群聊消息，请立即点击拒绝。
              </div>
            </div>

            {expiresAt && (
              <p
                className="text-[11px] text-center"
                style={{ color: "var(--md-outline)" }}
              >
                本链接有效期至{" "}
                {new Date(expiresAt).toLocaleTimeString("zh-CN", {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })}
              </p>
            )}

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                disabled={submitting !== null}
                onClick={() => submitDecision("reject")}
                className="m3-btn-outlined py-3 text-sm font-semibold cursor-pointer"
              >
                {submitting === "reject" ? "处理中..." : "拒绝"}
              </button>
              <button
                type="button"
                disabled={submitting !== null}
                onClick={() => submitDecision("approve")}
                className="m3-btn-filled py-3 text-sm font-semibold cursor-pointer"
              >
                {submitting === "approve" ? "提交中..." : "同意授权"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
