import type { Metadata } from "next";
import { getCurrentUser } from "@/lib/auth";
import {
  computeAuthCsrfToken,
  getAuthorizationRequestByTicket,
  isValidTicketFormat,
} from "@/lib/bot-auth";
import { BotAuthorizeCard } from "@/components/BotAuthorizeCard";
import { LoginView } from "@/components/LoginView";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "QQ 机器人授权 · 今天吃什么",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default async function BotAuthorizePage({
  params,
}: {
  params: Promise<{ ticket: string }>;
}) {
  const { ticket } = await params;
  const validFormat = isValidTicketFormat(ticket);
  const user = await getCurrentUser();

  if (!user) {
    return (
      <LoginView
        redirectTo={validFormat ? `/bot/authorize/${ticket}` : "/"}
      />
    );
  }

  // GET 仅用于展示，绝不消耗票据（防止 QQ 链接预览误消费）
  const record = validFormat ? getAuthorizationRequestByTicket(ticket) : null;

  if (!record) {
    return (
      <BotAuthorizeCard
        state="invalid"
        username={user.username}
        region={user.region}
        role={user.role}
      />
    );
  }

  if (record.status === "rejected") {
    return (
      <BotAuthorizeCard
        state="rejected"
        username={user.username}
        region={user.region}
        role={user.role}
      />
    );
  }

  if (record.status !== "pending") {
    return (
      <BotAuthorizeCard
        state="used"
        username={user.username}
        region={user.region}
        role={user.role}
      />
    );
  }

  if (record.isExpired) {
    return (
      <BotAuthorizeCard
        state="expired"
        username={user.username}
        region={user.region}
        role={user.role}
      />
    );
  }

  const csrfToken = computeAuthCsrfToken(user.id, record.ticketHash);

  return (
    <BotAuthorizeCard
      state="pending"
      username={user.username}
      region={user.region}
      role={user.role}
      ticket={ticket}
      csrfToken={csrfToken}
      expiresAt={record.expiresAt}
    />
  );
}
