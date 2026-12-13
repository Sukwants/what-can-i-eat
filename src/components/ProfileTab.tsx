"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Ban,
  Bot,
  Check,
  Clock,
  Heart,
  LogOut,
  MapPin,
  Pencil,
  RotateCcw,
  SlidersHorizontal,
  Star,
  Trash2,
} from "lucide-react";
import { AdminPanel } from "./AdminPanel";
import { ConditionPicker } from "./ConditionPicker";
import type {
  BotTokenSummary,
  Restaurant,
  RoundConditionDefaults,
  UserCheckin,
  UserPublic,
  Zone,
} from "@/lib/types";

interface ProfileTabProps {
  user: UserPublic;
  zones: Zone[];
  restaurants: Restaurant[];
  onUserUpdated: (user: UserPublic) => void;
  onRefreshData: () => Promise<void>;
  onOpenRestaurant: (id: string) => void;
}

const PRESET_REGIONS = [
  "川渝",
  "广东",
  "湖南",
  "江浙",
  "东北",
  "北京",
  "福建",
  "山东",
  "河南",
  "西北",
  "云贵",
  "清淡党",
  "重辣星人",
];

const EMPTY_DEFAULTS: RoundConditionDefaults = {
  likes: [],
  dislikes: [],
  noExplore: false,
  excludedZoneIds: [],
  excludedRestaurantIds: [],
  excludedTags: [],
};

export function ProfileTab({
  user,
  zones,
  restaurants,
  onUserUpdated,
  onRefreshData,
  onOpenRestaurant,
}: ProfileTabProps) {
  const [regionInput, setRegionInput] = useState(user.region);
  const [savingRegion, setSavingRegion] = useState(false);
  const [savedRegionToast, setSavedRegionToast] = useState(false);
  const [defaultConditions, setDefaultConditions] =
    useState<RoundConditionDefaults>(user.defaultConditions ?? EMPTY_DEFAULTS);
  const [savingDefaults, setSavingDefaults] = useState(false);
  const [savedDefaultsToast, setSavedDefaultsToast] = useState(false);
  const [defaultsError, setDefaultsError] = useState<string | null>(null);
  const saveSeqRef = useRef(0);
  const [checkins, setCheckins] = useState<UserCheckin[]>([]);
  const [botTokens, setBotTokens] = useState<BotTokenSummary[]>([]);
  const [revokingTokenId, setRevokingTokenId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRestId, setEditRestId] = useState("");
  const [editWinId, setEditWinId] = useState("");
  const [editRating, setEditRating] = useState<string>("");

  useEffect(() => {
    setRegionInput(user.region);
  }, [user.region]);

  useEffect(() => {
    if (user.defaultConditions) {
      setDefaultConditions(user.defaultConditions);
    }
  }, [user.defaultConditions]);

  useEffect(() => {
    fetch("/api/checkins")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.checkins) setCheckins(data.checkins);
      })
      .catch(() => {});
  }, [restaurants]);

  useEffect(() => {
    fetch("/api/bot/tokens")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (Array.isArray(data?.tokens)) setBotTokens(data.tokens);
      })
      .catch(() => {});
  }, []);

  async function revokeBotToken(id: string) {
    setRevokingTokenId(id);
    try {
      const res = await fetch("/api/bot/tokens", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.tokens)) {
          setBotTokens(data.tokens);
        } else {
          setBotTokens((prev) => prev.filter((t) => t.id !== id));
        }
      }
    } finally {
      setRevokingTokenId(null);
    }
  }

  function startEditCheckin(c: UserCheckin) {
    setEditingId(c.id);
    setEditRestId(c.restaurantId);
    setEditWinId(c.windowId ?? "");
    setEditRating(c.rating !== null ? String(c.rating) : "");
  }

  async function saveEditCheckin(id: string) {
    const ratingVal =
      editRating === "" ? null : Number.parseInt(editRating, 10);
    const res = await fetch(`/api/checkins/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        restaurantId: editRestId,
        windowId: editWinId || null,
        rating: ratingVal,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      setCheckins(data.checkins ?? []);
      setEditingId(null);
      await onRefreshData();
    }
  }

  async function deleteCheckin(id: string) {
    const res = await fetch(`/api/checkins/${id}`, { method: "DELETE" });
    if (res.ok) {
      const data = await res.json();
      setCheckins(data.checkins ?? []);
      if (editingId === id) setEditingId(null);
      await onRefreshData();
    }
  }

  const myFavorites = useMemo(
    () =>
      restaurants.filter((r) =>
        r.favorites.some((f) => f.userId === user.id)
      ),
    [restaurants, user.id]
  );

  const myBlacklists = useMemo(
    () =>
      restaurants.filter((r) =>
        r.blacklists.some((b) => b.userId === user.id)
      ),
    [restaurants, user.id]
  );

  async function saveRegion(nextRegion: string) {
    const trimmed = nextRegion.trim();
    if (!trimmed) return;
    setSavingRegion(true);
    setSavedRegionToast(false);
    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ region: trimmed }),
      });
      if (res.ok) {
        const data = await res.json();
        onUserUpdated(data.user);
        setRegionInput(data.user.region);
        setSavedRegionToast(true);
        setTimeout(() => setSavedRegionToast(false), 1800);
        await onRefreshData();
      }
    } finally {
      setSavingRegion(false);
    }
  }

  async function saveDefaultConditions(next: Partial<RoundConditionDefaults>) {
    const merged: RoundConditionDefaults = {
      ...defaultConditions,
      ...next,
    };
    setDefaultConditions(merged);
    setSavingDefaults(true);
    setSavedDefaultsToast(false);
    setDefaultsError(null);
    const seq = ++saveSeqRef.current;
    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defaultConditions: merged }),
      });
      const data = await res.json().catch(() => ({}));
      if (seq !== saveSeqRef.current) return;
      if (res.ok && data.user) {
        onUserUpdated(data.user);
        setDefaultConditions(data.defaultConditions ?? merged);
        setSavedDefaultsToast(true);
        setTimeout(() => {
          if (seq === saveSeqRef.current) setSavedDefaultsToast(false);
        }, 1800);
      } else {
        setDefaultsError(data.error || "保存失败");
      }
    } catch {
      if (seq === saveSeqRef.current) {
        setDefaultsError("网络错误，保存失败");
      }
    } finally {
      if (seq === saveSeqRef.current) {
        setSavingDefaults(false);
      }
    }
  }

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/";
  }

  const hasAnyDefaults =
    defaultConditions.likes.length > 0 ||
    defaultConditions.dislikes.length > 0 ||
    defaultConditions.noExplore ||
    defaultConditions.excludedZoneIds.length > 0 ||
    defaultConditions.excludedRestaurantIds.length > 0 ||
    defaultConditions.excludedTags.length > 0;

  return (
    <div className="space-y-4">
      {/* Compact Single-Row Profile Header + Region Selector */}
      <section className="m3-card-elevated p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-12 h-12 rounded-2xl flex items-center justify-center text-lg font-bold shrink-0"
              style={{
                backgroundColor: "var(--md-primary-container)",
                color: "var(--md-on-primary-container)",
              }}
            >
              {user.username.slice(0, 1).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-bold truncate">{user.username}</h2>
                {user.role === "admin" && (
                  <span
                    className="text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: "var(--md-surface-container-high)",
                      color: "var(--md-on-surface-variant)",
                    }}
                  >
                    管理员
                  </span>
                )}
              </div>
              <div className="mt-0.5">
                <span
                  className="text-xs font-semibold"
                  style={{ color: "var(--md-primary)" }}
                >
                  {user.region}
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleLogout}
            className="m3-btn-outlined px-3.5 py-2 text-xs inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            退出
          </button>
        </div>

        {/* Region Palate Editor */}
        <div
          className="rounded-2xl p-3.5 space-y-3"
          style={{ backgroundColor: "var(--md-surface-container)" }}
        >
          <div className="text-xs font-bold flex items-center gap-1.5">
            <MapPin
              className="w-3.5 h-3.5"
              style={{ color: "var(--md-primary)" }}
            />
            口味地区
          </div>

          <div className="flex flex-wrap gap-1.5">
            {PRESET_REGIONS.map((reg) => (
              <button
                key={reg}
                type="button"
                onClick={() => saveRegion(reg)}
                className={`px-3 py-1.5 text-xs font-medium cursor-pointer ${
                  user.region === reg ? "m3-chip-active" : "m3-chip"
                }`}
              >
                {reg}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveRegion(regionInput);
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              maxLength={20}
              value={regionInput}
              onChange={(e) => setRegionInput(e.target.value)}
              placeholder="自定义地区"
              className="m3-input flex-1 min-w-0 px-3.5 py-2 text-sm"
            />
            <button
              type="submit"
              disabled={savingRegion}
              className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1 shrink-0 cursor-pointer"
            >
              {savedRegionToast ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  已保存
                </>
              ) : (
                "保存"
              )}
            </button>
          </form>
        </div>
      </section>

      {/* Personal Default Round Conditions */}
      <section className="m3-card p-4 sm:p-5 space-y-3.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="space-y-0.5">
            <h3 className="text-sm font-bold flex items-center gap-1.5">
              <SlidersHorizontal
                className="w-4 h-4"
                style={{ color: "var(--md-primary)" }}
              />
              本轮条件个人缺省值
            </h3>
            <p
              className="text-[11px]"
              style={{ color: "var(--md-on-surface-variant)" }}
            >
              建房或新加入房间时自动带入，不覆盖已进行的房间；个人拉黑继续自动生效。
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {savingDefaults ? (
              <span
                className="text-[11px] font-medium"
                style={{ color: "var(--md-outline)" }}
              >
                保存中...
              </span>
            ) : savedDefaultsToast ? (
              <span
                className="text-[11px] font-semibold inline-flex items-center gap-1"
                style={{ color: "var(--md-primary)" }}
              >
                <Check className="w-3.5 h-3.5" />
                已保存
              </span>
            ) : null}
            {hasAnyDefaults && (
              <button
                type="button"
                onClick={() => saveDefaultConditions(EMPTY_DEFAULTS)}
                className="text-xs font-semibold inline-flex items-center gap-1 px-2.5 py-1 rounded-full m3-btn-outlined cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                清空
              </button>
            )}
          </div>
        </div>

        {defaultsError && (
          <div
            className="rounded-2xl px-3.5 py-2 text-xs font-medium"
            style={{
              backgroundColor: "var(--md-error-container)",
              color: "var(--md-on-error-container)",
            }}
          >
            {defaultsError}
          </div>
        )}

        <ConditionPicker
          userId={user.id}
          restaurants={restaurants}
          likes={defaultConditions.likes}
          dislikes={defaultConditions.dislikes}
          noExplore={defaultConditions.noExplore}
          onChange={(next) => saveDefaultConditions(next)}
        />
      </section>

      {/* Favorites & Blacklists */}
      <section className="grid sm:grid-cols-2 gap-3.5">
        <div className="m3-card p-4 space-y-2.5">
          <h3 className="text-sm font-bold flex items-center gap-1.5">
            <Heart className="w-4 h-4" style={{ color: "var(--md-primary)" }} />
            收藏 ({myFavorites.length})
          </h3>
          {myFavorites.length === 0 ? (
            <p className="text-xs" style={{ color: "var(--md-outline)" }}>
              暂无
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {myFavorites.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => onOpenRestaurant(r.id)}
                  className="m3-chip-active px-3 py-1.5 text-xs font-medium cursor-pointer"
                >
                  {r.name}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="m3-card p-4 space-y-2.5">
          <h3 className="text-sm font-bold flex items-center gap-1.5">
            <Ban className="w-4 h-4" style={{ color: "var(--md-error)" }} />
            拉黑 ({myBlacklists.length})
          </h3>
          {myBlacklists.length === 0 ? (
            <p className="text-xs" style={{ color: "var(--md-outline)" }}>
              暂无
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {myBlacklists.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => onOpenRestaurant(r.id)}
                  className="m3-chip-excluded px-3 py-1.5 text-xs font-medium cursor-pointer"
                >
                  {r.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Recent Checkins */}
      <section className="m3-card p-4 space-y-2.5">
        <h3 className="text-sm font-bold flex items-center gap-1.5">
          <Clock className="w-4 h-4" style={{ color: "var(--md-primary)" }} />
          用餐记录与评分
        </h3>
        {checkins.length === 0 ? (
          <p className="text-xs" style={{ color: "var(--md-outline)" }}>
            暂无
          </p>
        ) : (
          <div className="space-y-2">
            {checkins.slice(0, 20).map((c) => {
              const isEditing = editingId === c.id;
              const editRest = restaurants.find((r) => r.id === editRestId);
              return (
                <div
                  key={c.id}
                  className="rounded-2xl px-3.5 py-2.5 space-y-2"
                  style={{ backgroundColor: "var(--md-surface-container)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenRestaurant(c.restaurantId)}
                      className="min-w-0 text-left truncate cursor-pointer hover:underline"
                    >
                      <span className="text-sm font-semibold">
                        {c.restaurantName}
                      </span>
                      {c.windowName && (
                        <span
                          className="text-xs ml-1.5"
                          style={{ color: "var(--md-primary)" }}
                        >
                          · {c.windowName}
                        </span>
                      )}
                      <span
                        className="text-xs ml-2"
                        style={{ color: "var(--md-on-surface-variant)" }}
                      >
                        {c.zoneName}
                        {c.roomCode ? ` · ${c.roomCode}` : ""}
                      </span>
                    </button>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className="text-xs font-semibold inline-flex items-center gap-0.5"
                        style={{
                          color:
                            c.rating !== null
                              ? "var(--md-primary)"
                              : "var(--md-outline)",
                        }}
                      >
                        <Star className="w-3 h-3" />
                        {c.rating !== null ? `${c.rating}分` : "未评"}
                      </span>
                      <span
                        className="text-xs"
                        style={{ color: "var(--md-outline)" }}
                      >
                        {c.mealDate}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          isEditing ? setEditingId(null) : startEditCheckin(c)
                        }
                        className="p-1 rounded-full hover:opacity-80 cursor-pointer"
                        title="修改"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteCheckin(c.id)}
                        className="p-1 rounded-full hover:opacity-80 cursor-pointer"
                        style={{ color: "var(--md-error)" }}
                        title="取消记录"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {isEditing && (
                    <div className="pt-2 border-t space-y-2" style={{ borderColor: "var(--md-outline-variant)" }}>
                      <div className="grid sm:grid-cols-2 gap-2">
                        <select
                          value={editRestId}
                          onChange={(e) => {
                            setEditRestId(e.target.value);
                            setEditWinId("");
                          }}
                          className="m3-input px-2.5 py-1.5 text-xs"
                        >
                          {restaurants.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.zoneName} - {r.name}
                            </option>
                          ))}
                        </select>
                        {editRest?.kind === "canteen" &&
                        editRest.windows.length > 0 ? (
                          <select
                            value={editWinId}
                            onChange={(e) => setEditWinId(e.target.value)}
                            className="m3-input px-2.5 py-1.5 text-xs"
                          >
                            <option value="">整座食堂（不指定窗口）</option>
                            {editRest.windows.map((w) => (
                              <option key={w.id} value={w.id}>
                                {w.floorLabel || w.floorId} - {w.name}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <select
                            value={editRating}
                            onChange={(e) => setEditRating(e.target.value)}
                            className="m3-input px-2.5 py-1.5 text-xs"
                          >
                            <option value="">不评分</option>
                            {[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => (
                              <option key={n} value={n}>
                                {n} 分
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                      {editRest?.kind === "canteen" &&
                        editRest.windows.length > 0 && (
                          <select
                            value={editRating}
                            onChange={(e) => setEditRating(e.target.value)}
                            className="m3-input w-full px-2.5 py-1.5 text-xs"
                          >
                            <option value="">不评分</option>
                            {[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => (
                              <option key={n} value={n}>
                                {n} 分
                              </option>
                            ))}
                          </select>
                        )}
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="m3-btn-outlined px-3 py-1 text-xs cursor-pointer"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() => saveEditCheckin(c.id)}
                          className="m3-btn-filled px-3 py-1 text-xs cursor-pointer"
                        >
                          保存
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Authorized QQ Bot Sessions */}
      <section className="m3-card p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold flex items-center gap-1.5">
            <Bot className="w-4 h-4" style={{ color: "var(--md-primary)" }} />
            QQ 机器人授权 ({botTokens.length})
          </h3>
        </div>
        {botTokens.length === 0 ? (
          <p className="text-xs" style={{ color: "var(--md-outline)" }}>
            暂无已授权的 QQ 机器人会话（可在 QQ 私聊机器人发送 /login 绑定）
          </p>
        ) : (
          <div className="space-y-2">
            {botTokens.map((t) => (
              <div
                key={t.id}
                className="rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2"
                style={{ backgroundColor: "var(--md-surface-container)" }}
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold truncate">{t.label}</div>
                  <div
                    className="text-[11px] mt-0.5"
                    style={{ color: "var(--md-on-surface-variant)" }}
                  >
                    到期{" "}
                    {new Date(t.expiresAt).toLocaleDateString("zh-CN")}
                    {t.lastUsedAt
                      ? ` · 最近使用 ${new Date(t.lastUsedAt).toLocaleString("zh-CN", {
                          month: "2-digit",
                          day: "2-digit",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}`
                      : " · 尚未使用"}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={revokingTokenId === t.id}
                  onClick={() => revokeBotToken(t.id)}
                  className="m3-btn-outlined px-3 py-1 text-xs font-semibold shrink-0 cursor-pointer"
                  style={{ color: "var(--md-error)" }}
                >
                  {revokingTokenId === t.id ? "撤销中..." : "撤销"}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Admin Console */}
      {user.role === "admin" && (
        <AdminPanel
          currentUser={user}
          zones={zones}
          onRefreshGlobal={onRefreshData}
        />
      )}
    </div>
  );
}
