"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Bell,
  BellOff,
  Dices,
  Megaphone,
  Store,
  User as UserIcon,
  Users,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { ThemeToggle } from "./ThemeToggle";
import { DecisionTab } from "./DecisionTab";
import { RoomsTab } from "./RoomsTab";
import { RestaurantsTab } from "./RestaurantsTab";
import { ProfileTab } from "./ProfileTab";
import { IcpFooter } from "./IcpFooter";
import type { MealBroadcast, Restaurant, UserPublic, Zone } from "@/lib/types";

type TabId = "decide" | "rooms" | "restaurants" | "profile";

interface AppShellProps {
  initialUser: UserPublic;
  initialZones: Zone[];
  initialRestaurants: Restaurant[];
  initialTab?: TabId;
  initialRoomCode?: string | null;
  icpBeian?: string;
}

const NAV_ITEMS: Array<{
  id: TabId;
  label: string;
  shortLabel: string;
  icon: typeof Dices;
}> = [
  { id: "decide", label: "吃什么", shortLabel: "吃什么", icon: Dices },
  { id: "rooms", label: "组队", shortLabel: "组队", icon: Users },
  { id: "restaurants", label: "图鉴", shortLabel: "图鉴", icon: Store },
  { id: "profile", label: "我的", shortLabel: "我的", icon: UserIcon },
];

export function AppShell({
  initialUser,
  initialZones,
  initialRestaurants,
  initialTab = "decide",
  initialRoomCode = null,
  icpBeian,
}: AppShellProps) {
  const [user, setUser] = useState<UserPublic>(initialUser);
  const [zones, setZones] = useState<Zone[]>(initialZones);
  const [restaurants, setRestaurants] =
    useState<Restaurant[]>(initialRestaurants);
  const [activeTab, setActiveTab] = useState<TabId>(
    initialRoomCode ? "rooms" : initialTab
  );
  const [activeRoomCode, setActiveRoomCode] = useState<string | null>(
    initialRoomCode ? initialRoomCode.toUpperCase() : null
  );
  const [selectedRestaurantId, setSelectedRestaurantId] = useState<
    string | null
  >(null);

  // Global real-time "吃什么？" broadcast toast queue (deduped by room+user, 5s TTL)
  const [toasts, setToasts] = useState<
    Array<MealBroadcast & { receivedAt: number }>
  >([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [muteBroadcasts, setMuteBroadcasts] = useState(false);

  useEffect(() => {
    try {
      if (window.localStorage.getItem("eat_mute_broadcasts") === "1") {
        setMuteBroadcasts(true);
      }
    } catch {
      // ignore storage error
    }
  }, []);

  function toggleMuteBroadcasts() {
    setMuteBroadcasts((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("eat_mute_broadcasts", next ? "1" : "0");
      } catch {
        // ignore storage error
      }
      if (next) setToasts([]);
      return next;
    });
  }

  useEffect(() => {
    const es = new EventSource("/api/broadcast/stream");
    es.onmessage = (evt) => {
      try {
        const data = JSON.parse(evt.data);
        if (data.type === "broadcast" && data.broadcast) {
          const item = {
            ...(data.broadcast as MealBroadcast),
            receivedAt: Date.now(),
          };
          setToasts((prev) => {
            const idx = prev.findIndex(
              (x) =>
                x.roomCode === item.roomCode && x.username === item.username
            );
            if (idx >= 0) {
              const next = [...prev];
              next[idx] = item;
              return next;
            }
            return [item, ...prev].slice(0, 4);
          });
        }
      } catch {
        // ignore ping/parse error
      }
    };
    return () => es.close();
  }, []);

  useEffect(() => {
    if (toasts.length === 0) return;
    const timer = setInterval(() => {
      const t = Date.now();
      setNowMs(t);
      setToasts((prev) => prev.filter((item) => t - item.receivedAt < 5000));
    }, 200);
    return () => clearInterval(timer);
  }, [toasts.length]);

  const refreshData = useCallback(async () => {
    const [zRes, rRes] = await Promise.all([
      fetch("/api/zones"),
      fetch("/api/restaurants"),
    ]);
    if (zRes.ok) {
      const zd = await zRes.json();
      setZones(zd.zones ?? []);
    }
    if (rRes.ok) {
      const rd = await rRes.json();
      setRestaurants(rd.restaurants ?? []);
    }
  }, []);

  function openRestaurantFromAnywhere(id: string) {
    setActiveTab("restaurants");
    setSelectedRestaurantId(id);
  }

  function joinRoomFromAnywhere(code: string) {
    setActiveRoomCode(code.toUpperCase());
    setActiveTab("rooms");
  }

  const visibleToasts = muteBroadcasts
    ? []
    : toasts.filter(
        (b) => !(activeTab === "rooms" && activeRoomCode === b.roomCode)
      );
  const takeoverToast = visibleToasts.find((b) => (b.combo ?? 1) >= 200) ?? null;

  return (
    <div className="min-h-dvh flex flex-col md:flex-row">
      {/* 200+ Combo Fullscreen Takeover */}
      {takeoverToast && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[95] flex flex-col items-center justify-center p-6 text-center animate-pop-in"
          style={{
            backgroundColor: "var(--md-error-container)",
            color: "var(--md-on-error-container)",
          }}
        >
          <div className="max-w-xl space-y-5">
            <Megaphone className="w-14 h-14 mx-auto" />
            <div className="text-3xl sm:text-5xl font-black leading-tight break-words">
              @{takeoverToast.username}：{takeoverToast.message}
            </div>
            <div className="text-xl font-black">
              ×{takeoverToast.combo} · 房间 {takeoverToast.roomCode}
            </div>
            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  const code = takeoverToast.roomCode;
                  setToasts((prev) =>
                    prev.filter((x) => x.id !== takeoverToast.id)
                  );
                  joinRoomFromAnywhere(code);
                }}
                className="m3-btn-filled px-6 py-3 text-sm cursor-pointer"
              >
                马上进房
              </button>
              <button
                type="button"
                onClick={() =>
                  setToasts((prev) =>
                    prev.filter((x) => x.id !== takeoverToast.id)
                  )
                }
                className="m3-btn-outlined px-5 py-3 text-sm cursor-pointer"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Desktop Left M3 Navigation Rail */}
      <aside
        className="hidden md:flex md:flex-col md:w-60 lg:w-64 shrink-0 border-r p-4 sticky top-0 h-dvh justify-between"
        style={{
          backgroundColor: "var(--md-surface-container-low)",
          borderColor: "var(--md-outline-variant)",
        }}
      >
        <div className="space-y-6">
          <div className="flex items-center gap-3 px-2 pt-1">
            <div
              className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
              style={{
                backgroundColor: "var(--md-primary-container)",
                color: "var(--md-on-primary-container)",
              }}
            >
              <UtensilsCrossed className="w-5 h-5" />
            </div>
            <div className="font-bold text-base">今天吃什么</div>
          </div>

          <nav className="space-y-1.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className="w-full flex items-center gap-3.5 px-4 py-3 rounded-full text-sm font-semibold transition-colors cursor-pointer"
                  style={
                    active
                      ? {
                          backgroundColor: "var(--md-primary-container)",
                          color: "var(--md-on-primary-container)",
                        }
                      : { color: "var(--md-on-surface-variant)" }
                  }
                >
                  <Icon className="w-5 h-5" />
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <span
              className="text-[11px] font-medium"
              style={{ color: "var(--md-on-surface-variant)" }}
            >
              广播通知
            </span>
            <button
              type="button"
              onClick={toggleMuteBroadcasts}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition"
              style={{
                backgroundColor: muteBroadcasts
                  ? "var(--md-surface-container-highest)"
                  : "var(--md-primary-container)",
                color: muteBroadcasts
                  ? "var(--md-on-surface-variant)"
                  : "var(--md-on-primary-container)",
              }}
              title={muteBroadcasts ? "点击开启广播通知" : "点击屏蔽所有广播通知"}
            >
              {muteBroadcasts ? (
                <>
                  <BellOff className="w-3.5 h-3.5" />
                  已屏蔽
                </>
              ) : (
                <>
                  <Bell className="w-3.5 h-3.5" />
                  已开启
                </>
              )}
            </button>
          </div>
          <div className="flex items-center justify-between px-1">
            <span
              className="text-[11px] font-medium"
              style={{ color: "var(--md-on-surface-variant)" }}
            >
              主题
            </span>
            <ThemeToggle />
          </div>
          <button
            type="button"
            onClick={() => setActiveTab("profile")}
            className="w-full rounded-2xl p-3 flex items-center gap-3 text-left transition hover:opacity-85 cursor-pointer"
            style={{ backgroundColor: "var(--md-surface-container)" }}
          >
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center font-bold text-sm shrink-0"
              style={{
                backgroundColor: "var(--md-primary)",
                color: "var(--md-on-primary)",
              }}
            >
              {user.username.slice(0, 1).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold truncate">{user.username}</div>
              <div
                className="text-[11px] truncate"
                style={{ color: "var(--md-on-surface-variant)" }}
              >
                {user.region}
              </div>
            </div>
          </button>
        </div>
      </aside>

      {/* Mobile Sticky Top App Bar */}
      <header
        className="md:hidden sticky top-0 z-30 px-4 py-2.5 flex items-center justify-between gap-2 border-b backdrop-blur-md"
        style={{
          backgroundColor: "color-mix(in srgb, var(--md-surface) 90%, transparent)",
          borderColor: "color-mix(in srgb, var(--md-outline-variant) 55%, transparent)",
        }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
            style={{
              backgroundColor: "var(--md-primary-container)",
              color: "var(--md-on-primary-container)",
            }}
          >
            <UtensilsCrossed className="w-4 h-4" />
          </div>
          <div className="font-bold text-sm truncate">今天吃什么</div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={toggleMuteBroadcasts}
            className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer transition"
            style={{
              backgroundColor: muteBroadcasts
                ? "var(--md-surface-container-highest)"
                : "var(--md-surface-container)",
              color: muteBroadcasts
                ? "var(--md-outline)"
                : "var(--md-primary)",
            }}
            aria-label={muteBroadcasts ? "开启广播通知" : "屏蔽所有通知"}
            title={muteBroadcasts ? "已屏蔽通知（点击开启）" : "屏蔽所有通知"}
          >
            {muteBroadcasts ? (
              <BellOff className="w-4 h-4" />
            ) : (
              <Bell className="w-4 h-4" />
            )}
          </button>
          <ThemeToggle compact />
          <button
            type="button"
            onClick={() => setActiveTab("profile")}
            className="text-xs font-semibold px-2.5 py-1.5 rounded-full truncate max-w-[140px] cursor-pointer"
            style={{
              backgroundColor: "var(--md-surface-container)",
              color: "var(--md-on-surface)",
            }}
          >
            @{user.username}
          </button>
        </div>
      </header>

      {/* Global Broadcast Stack (deduped in-place; mobile compact 1-slot below header, desktop 3.5 slots) */}
      {visibleToasts.length > 0 && (
        <div
          className="fixed top-14 left-3 right-3 md:left-auto md:top-4 md:right-4 z-50 md:w-[22rem] md:max-h-[268px] overflow-hidden pointer-events-none flex flex-col gap-2"
          style={
            visibleToasts.length >= 4
              ? {
                  maskImage:
                    "linear-gradient(to bottom, #000 0%, #000 76%, transparent 100%)",
                  WebkitMaskImage:
                    "linear-gradient(to bottom, #000 0%, #000 76%, transparent 100%)",
                }
              : undefined
          }
        >
          {visibleToasts.map((b, idx) => {
            const age = nowMs - b.receivedAt;
            const fading = age >= 4300;
            const heat = Math.min(1, ((b.combo ?? 1) - 1) / 49);
            const bluePct = Math.round((1 - heat) * 100);
            const redPct = Math.round(heat * 100);
            return (
              <div
                key={`${b.roomCode}-${b.username}`}
                className={`${
                  idx > 0 ? "hidden md:flex" : "flex"
                } animate-pop-in pointer-events-auto min-h-[60px] md:min-h-[68px] shrink-0 rounded-2xl px-3.5 py-2 md:py-2.5 shadow-xl border items-center justify-between gap-2.5 transition-all duration-500 ${
                  fading ? "opacity-0 -translate-y-1" : "opacity-100"
                }`}
                style={{
                  backgroundColor: `color-mix(in srgb, var(--md-primary-container) ${bluePct}%, var(--md-error-container) ${redPct}%)`,
                  color: `color-mix(in srgb, var(--md-on-primary-container) ${bluePct}%, var(--md-on-error-container) ${redPct}%)`,
                  borderColor: `color-mix(in srgb, var(--md-primary) ${bluePct}%, var(--md-error) ${redPct}%)`,
                }}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Megaphone className="w-4 h-4 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs sm:text-sm font-bold leading-snug break-words">
                      @{b.username}：{b.message}
                      {(b.combo ?? 1) > 1 && (
                        <span className="ml-1.5 text-xs font-black">
                          ×{b.combo}
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-[11px] opacity-80">
                      房间 {b.roomCode}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => joinRoomFromAnywhere(b.roomCode)}
                    className="px-3 py-1.5 text-xs font-semibold rounded-full cursor-pointer"
                    style={{
                      backgroundColor: `color-mix(in srgb, var(--md-primary) ${bluePct}%, var(--md-error) ${redPct}%)`,
                      color: "#ffffff",
                    }}
                  >
                    进房
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setToasts((prev) => prev.filter((x) => x.id !== b.id))
                    }
                    className="p-1.5 rounded-full opacity-75 hover:opacity-100 cursor-pointer"
                    aria-label="关闭通知"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 px-4 sm:px-6 lg:px-10 py-4 pb-28 md:pb-10 max-w-4xl w-full mx-auto space-y-4">

        {activeTab === "decide" && (
          <DecisionTab
            user={user}
            zones={zones}
            restaurants={restaurants}
            onRefreshData={refreshData}
            onOpenRestaurant={openRestaurantFromAnywhere}
            onBroadcastRoomCreated={joinRoomFromAnywhere}
          />
        )}
        {activeTab === "rooms" && (
          <RoomsTab
            user={user}
            zones={zones}
            restaurants={restaurants}
            activeCode={activeRoomCode}
            onActiveCodeChange={setActiveRoomCode}
            onRefreshData={refreshData}
            onOpenRestaurant={openRestaurantFromAnywhere}
          />
        )}
        {activeTab === "restaurants" && (
          <RestaurantsTab
            user={user}
            zones={zones}
            restaurants={restaurants}
            selectedRestaurantId={selectedRestaurantId}
            onSelectRestaurant={setSelectedRestaurantId}
            onRefreshData={refreshData}
          />
        )}
        {activeTab === "profile" && (
          <ProfileTab
            user={user}
            zones={zones}
            restaurants={restaurants}
            onUserUpdated={setUser}
            onRefreshData={refreshData}
            onOpenRestaurant={openRestaurantFromAnywhere}
          />
        )}
        <IcpFooter beian={icpBeian} className="pt-6 pb-2" />
      </main>

      {/* Mobile M3 Bottom Navigation Bar */}
      <nav
        className="md:hidden fixed bottom-0 inset-x-0 z-40 border-t px-2 pt-2 pb-safe"
        style={{
          backgroundColor: "var(--md-surface-container-low)",
          borderColor: "color-mix(in srgb, var(--md-outline-variant) 65%, transparent)",
        }}
      >
        <div className="grid grid-cols-4 gap-1 max-w-md mx-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className="flex flex-col items-center justify-center gap-1 py-1 cursor-pointer"
              >
                <span
                  className="w-14 h-8 rounded-full flex items-center justify-center transition-colors"
                  style={
                    active
                      ? {
                          backgroundColor: "var(--md-primary-container)",
                          color: "var(--md-on-primary-container)",
                        }
                      : { color: "var(--md-on-surface-variant)" }
                  }
                >
                  <Icon className="w-5 h-5" />
                </span>
                <span
                  className="text-[11px] font-semibold"
                  style={{
                    color: active
                      ? "var(--md-on-surface)"
                      : "var(--md-on-surface-variant)",
                  }}
                >
                  {item.shortLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
