"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Dices,
  Heart,
  MapPin,
  Megaphone,
  RefreshCw,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { BlackScoldModal } from "./BlackScoldModal";
import { BloodRedModal } from "./BloodRedModal";
import { CheckinModal } from "./CheckinModal";
import { ConditionPicker } from "./ConditionPicker";
import { createRapidClickState, recordRapidClick } from "@/lib/rapid-click";
import type { Restaurant, UserPublic, Zone } from "@/lib/types";

interface DecisionTabProps {
  user: UserPublic;
  zones: Zone[];
  restaurants: Restaurant[];
  onRefreshData: () => Promise<void>;
  onOpenRestaurant: (restaurantId: string) => void;
  onBroadcastRoomCreated: (roomCode: string) => void;
}

interface GroupStageView {
  groupId: string;
  candidateCount: number;
  relaxNotes: string[];
}

interface DrawViewState {
  picked: Restaurant;
  reason: string;
  egg: "kfc" | null;
  relaxNotes: string[];
  likeCount: number;
}

export function DecisionTab({
  user,
  zones,
  restaurants,
  onRefreshData,
  onOpenRestaurant,
  onBroadcastRoomCreated,
}: DecisionTabProps) {
  const defaultGroupIds = useMemo(() => {
    const defs = zones.filter((z) => z.defaultSelected).map((z) => z.id);
    return defs.length > 0 ? defs : zones.map((z) => z.id);
  }, [zones]);

  const [groupIds, setGroupIds] = useState<string[]>(defaultGroupIds);
  const [excludePersonalBlacklist, setExcludePersonalBlacklist] = useState(true);
  const [likes, setLikes] = useState<string[]>(
    () => user.defaultConditions?.likes ?? []
  );
  const [dislikes, setDislikes] = useState<string[]>(
    () => user.defaultConditions?.dislikes ?? []
  );
  const [noExplore, setNoExplore] = useState<boolean>(
    () => user.defaultConditions?.noExplore ?? false
  );

  const [drawnIds, setDrawnIds] = useState<string[]>([]);
  const [lockedGroupId, setLockedGroupId] = useState<string | null>(null);
  const [groupStage, setGroupStage] = useState<GroupStageView | null>(null);
  const [result, setResult] = useState<DrawViewState | null>(null);
  const [bloodRedOpen, setBloodRedOpen] = useState(false);
  const [checkinOpen, setCheckinOpen] = useState(false);

  const [drawing, setDrawing] = useState(false);
  const [combo, setCombo] = useState(0);
  const [scoldOpen, setScoldOpen] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
  const rapidRef = useRef(createRapidClickState());

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const t = setInterval(() => {
      const rem = Math.max(
        0,
        Math.ceil((rapidRef.current.cooldownUntil - Date.now()) / 1000)
      );
      setCooldownSec(rem);
    }, 250);
    return () => clearInterval(t);
  }, [cooldownSec]);
  const [lastBroadcastCode, setLastBroadcastCode] = useState<string | null>(
    null
  );
  const [checkedIn, setCheckedIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setGroupIds((prev) => (prev.length === 0 ? defaultGroupIds : prev));
  }, [defaultGroupIds]);

  const personalBlacklistCount = useMemo(
    () =>
      restaurants.filter((r) => r.blacklists.some((b) => b.userId === user.id))
        .length,
    [restaurants, user.id]
  );

  const selectedRestaurantCount = useMemo(() => {
    const set = new Set(groupIds);
    return restaurants.filter((r) => set.has(r.zoneId)).length;
  }, [restaurants, groupIds]);

  function toggleGroup(id: string) {
    setGroupIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
    setDrawnIds([]);
    setLockedGroupId(null);
    setGroupStage(null);
  }

  async function handleDecide(stage: "group" | "place", isRedraw: boolean) {
    if (groupIds.length === 0) {
      setError("请至少选择一个大区域");
      return;
    }

    setDrawing(true);
    setError(null);
    setCheckedIn(false);

    try {
      const res = await fetch("/api/decide", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stage,
          groupIds,
          likes,
          dislikes,
          noExplore,
          includePersonalBlacklist: excludePersonalBlacklist,
          drawnIds: isRedraw ? drawnIds : [],
          lockedGroupId: stage === "place" ? lockedGroupId : null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "无可选餐厅");
        setResult(null);
        setGroupStage(null);
        return;
      }

      const r = data.result;
      if (r.stage === "group") {
        setResult(null);
        setGroupStage({
          groupId: r.groupId,
          candidateCount: r.candidateCount ?? 0,
          relaxNotes: r.relaxNotes ?? [],
        });
        setDrawnIds([]);
        setLockedGroupId(r.nextLockedGroupId ?? r.groupId);
        return;
      }

      setGroupStage(null);
      setResult({
        picked: r.picked,
        reason: r.reason,
        egg: r.egg ?? null,
        relaxNotes: r.relaxNotes ?? [],
        likeCount: r.likeCount ?? 0,
      });
      setDrawnIds(r.nextDrawnIds ?? []);
      setLockedGroupId(r.nextLockedGroupId ?? null);
      if (r.exhausted) {
        setBloodRedOpen(true);
      }
    } catch {
      setError("网络错误");
    } finally {
      setDrawing(false);
    }
  }

  function handleBroadcast() {
    const res = recordRapidClick(rapidRef.current);
    if (res.rateLimited) {
      setCombo(0);
      setScoldOpen(true);
      return;
    }
    if (res.cooledDown) {
      setCombo(0);
      setCooldownSec(
        Math.max(1, Math.ceil((res.cooldownUntil - Date.now()) / 1000))
      );
      setError("连点达到 500 次，已关闭连点并拒绝服务 10s");
      if (res.combo >= 500) {
        fetch("/api/broadcast", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "吃什么？", combo: res.combo }),
        }).catch(() => {});
      }
      return;
    }
    setCombo(res.combo);
    setError(null);

    // 非阻塞：立即允许下一次连点
    fetch("/api/broadcast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "吃什么？", combo: res.combo }),
    })
      .then(async (resp) => {
        const data = await resp.json().catch(() => ({}));
        if (resp.status === 429) {
          const sec = data.retryAfterSec ?? 10;
          rapidRef.current.cooldownUntil = Date.now() + sec * 1000;
          setCooldownSec(sec);
          setCombo(0);
          setError(data.error || "请求过于频繁，请稍后再试");
          return;
        }
        if (!resp.ok) {
          setError(data.error || "广播失败");
          return;
        }
        if (data.room?.code) setLastBroadcastCode(data.room.code);
      })
      .catch(() => setError("网络错误"));
  }

  function resetConditions() {
    setGroupIds(defaultGroupIds);
    setLikes(user.defaultConditions?.likes ?? []);
    setDislikes(user.defaultConditions?.dislikes ?? []);
    setNoExplore(user.defaultConditions?.noExplore ?? false);
    setDrawnIds([]);
    setLockedGroupId(null);
    setGroupStage(null);
    setResult(null);
    setError(null);
  }

  const picked = result?.picked ?? null;
  const pickedGroupZone = groupStage
    ? zones.find((z) => z.id === groupStage.groupId) ?? null
    : null;

  return (
    <div className="space-y-4">
      <BlackScoldModal open={scoldOpen} onClose={() => setScoldOpen(false)} />

      <BloodRedModal
        open={bloodRedOpen}
        onClose={() => setBloodRedOpen(false)}
      />

      <CheckinModal
        restaurant={checkinOpen ? picked : null}
        onClose={() => setCheckinOpen(false)}
        onSubmitted={async () => {
          setCheckedIn(true);
          await onRefreshData();
        }}
      />

      {/* Main Action / Result Card */}
      <section className="m3-card-elevated p-5 sm:p-7 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <span
            className="text-xs font-medium"
            style={{ color: "var(--md-on-surface-variant)" }}
          >
            已选大区域{" "}
            <strong style={{ color: "var(--md-primary)" }}>
              {groupIds.length}
            </strong>{" "}
            个 · 共 {selectedRestaurantCount} 家
          </span>
          {lastBroadcastCode && (
            <button
              type="button"
              onClick={() => onBroadcastRoomCreated(lastBroadcastCode)}
              className="text-xs font-semibold underline cursor-pointer"
              style={{ color: "var(--md-primary)" }}
            >
              进入刚广播的房间 ({lastBroadcastCode})
            </button>
          )}
        </div>

        {/* Always-present huge circular primary broadcast button (supports rapid clicking) */}
        <div className="flex flex-col items-center py-2">
          <button
            type="button"
            disabled={cooldownSec > 0}
            onClick={handleBroadcast}
            className="m3-btn-filled w-40 h-40 sm:w-44 sm:h-44 rounded-full flex flex-col items-center justify-center gap-1.5 shadow-lg cursor-pointer"
          >
            <Megaphone className="w-8 h-8" />
            <span className="text-xl font-black tracking-wide">
              {cooldownSec > 0
                ? `冷却 ${cooldownSec}s`
                : `吃什么${combo > 1 ? ` ×${combo}` : ""}`}
            </span>
            <span className="text-[11px] font-medium opacity-85">
              {cooldownSec > 0 ? "连点过多暂拒服务" : "全网通知摇人"}
            </span>
          </button>
          <p className="mt-2 text-xs opacity-75">同一房间累计摇人 10 次，房间卡片（含成员偏好）将同步到接收广播的 QQ 群。</p>
        </div>

        {result && picked ? (
          <div key={picked.id} className="animate-pop-in space-y-4">
            {result.egg === "kfc" && (
              <div
                className="rounded-2xl px-3.5 py-2 text-xs font-bold inline-flex items-center gap-1.5"
                style={{
                  backgroundColor: "var(--md-primary-container)",
                  color: "var(--md-on-primary-container)",
                }}
              >
                <Sparkles className="w-4 h-4" />
                疯狂星期四彩蛋！
              </div>
            )}

            {result.relaxNotes.length > 0 && (
              <div
                className="rounded-2xl px-3.5 py-2 text-xs flex items-center gap-1.5"
                style={{
                  backgroundColor: "var(--md-surface-container-high)",
                  color: "var(--md-on-surface-variant)",
                }}
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                {result.relaxNotes.join("；")}
              </div>
            )}

            <div>
              <div className="flex items-center gap-1.5 flex-wrap mb-1.5">
                <span
                  className="text-xs font-medium px-2.5 py-0.5 rounded-full inline-flex items-center gap-1"
                  style={{
                    backgroundColor: "var(--md-surface-container-high)",
                    color: "var(--md-on-surface-variant)",
                  }}
                >
                  <MapPin className="w-3 h-3" />
                  {picked.zoneName}
                </span>
                {picked.kind === "canteen" && (
                  <span
                    className="text-xs font-medium px-2.5 py-0.5 rounded-full"
                    style={{
                      backgroundColor: "var(--md-primary-container)",
                      color: "var(--md-on-primary-container)",
                    }}
                  >
                    整座食堂（{picked.windows.length} 窗口）
                  </span>
                )}
                {picked.tags.slice(0, 8).map((tag) => (
                  <span
                    key={tag}
                    className="text-xs px-2 py-0.5 rounded-full"
                    style={{
                      backgroundColor: "var(--md-surface-container)",
                      color: "var(--md-on-surface-variant)",
                    }}
                  >
                    #{tag}
                  </span>
                ))}
              </div>
              <button
                type="button"
                onClick={() => onOpenRestaurant(picked.id)}
                className="text-left text-3xl sm:text-4xl font-bold tracking-tight hover:underline cursor-pointer"
              >
                {picked.name}
              </button>
              <p
                className="text-xs mt-1 font-medium"
                style={{ color: "var(--md-primary)" }}
              >
                {result.reason}
              </p>
              {picked.note && (
                <p
                  className="text-sm mt-1.5"
                  style={{ color: "var(--md-on-surface-variant)" }}
                >
                  {picked.note}
                </p>
              )}
              {picked.kind === "canteen" && picked.windows.length > 0 && (
                <div
                  className="mt-2.5 rounded-2xl p-3 space-y-1.5"
                  style={{ backgroundColor: "var(--md-surface-container)" }}
                >
                  <div
                    className="text-[11px] font-semibold"
                    style={{ color: "var(--md-on-surface-variant)" }}
                  >
                    可选窗口预览
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {picked.windows
                      .filter(
                        (w) =>
                          likes.length === 0 ||
                          likes.some(
                            (t) =>
                              w.tags.includes(t) ||
                              w.id === t ||
                              w.floorId === t
                          )
                      )
                      .slice(0, 5)
                      .map((w) => (
                        <span
                          key={w.id}
                          className="text-xs px-2.5 py-1 rounded-xl"
                          style={{
                            backgroundColor: "var(--md-chip-bg)",
                            color: "var(--md-on-surface)",
                          }}
                        >
                          {w.floorId ? `${w.floorId.split("-").pop()?.toUpperCase()} ` : ""}
                          {w.name}
                        </span>
                      ))}
                  </div>
                </div>
              )}
            </div>

            {picked.favorites.length > 0 && (
              <div
                className="flex flex-wrap gap-2 text-xs"
                style={{ color: "var(--md-on-surface-variant)" }}
              >
                <span className="inline-flex items-center gap-1">
                  <Heart
                    className="w-3.5 h-3.5"
                    style={{ color: "var(--md-primary)" }}
                  />
                  {picked.favorites
                    .slice(0, 3)
                    .map((f) => `${f.username}(${f.region})`)
                    .join("、")}
                </span>
              </div>
            )}

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setCheckinOpen(true)}
                disabled={checkedIn}
                className="m3-btn-filled flex-1 py-3 px-4 text-sm inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                {checkedIn ? "已打卡" : "就去这家"}
              </button>
              <button
                type="button"
                onClick={() => handleDecide("place", true)}
                disabled={drawing}
                className="m3-btn-tonal py-3 px-4 text-sm inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <RefreshCw
                  className={`w-4 h-4 ${drawing ? "animate-spin" : ""}`}
                />
                换一个
              </button>
              <button
                type="button"
                onClick={() => handleDecide("group", false)}
                disabled={drawing}
                className="m3-btn-outlined py-3 px-3 text-xs cursor-pointer"
                title="重新随机大区域"
              >
                重抽大区
              </button>
            </div>
          </div>
        ) : groupStage ? (
          <div key={groupStage.groupId} className="animate-pop-in space-y-4">
            {groupStage.relaxNotes.length > 0 && (
              <div
                className="rounded-2xl px-3.5 py-2 text-xs flex items-center gap-1.5"
                style={{
                  backgroundColor: "var(--md-surface-container-high)",
                  color: "var(--md-on-surface-variant)",
                }}
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                {groupStage.relaxNotes.join("；")}
              </div>
            )}
            <div>
              <span
                className="text-xs font-semibold px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 mb-2"
                style={{
                  backgroundColor: "var(--md-primary-container)",
                  color: "var(--md-on-primary-container)",
                }}
              >
                <MapPin className="w-3 h-3" />
                第一阶段 · 已选大区
              </span>
              <div className="text-3xl sm:text-4xl font-bold tracking-tight">
                {pickedGroupZone?.name ?? groupStage.groupId}
              </div>
              <p
                className="text-xs mt-1"
                style={{ color: "var(--md-on-surface-variant)" }}
              >
                {pickedGroupZone?.description
                  ? `${pickedGroupZone.description} · `
                  : ""}
                区内 {groupStage.candidateCount} 个可用候选
              </p>
            </div>
            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                disabled={drawing}
                onClick={() => handleDecide("place", false)}
                className="m3-btn-filled flex-1 py-3.5 px-5 text-sm inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <Dices className={`w-4 h-4 ${drawing ? "animate-spin" : ""}`} />
                {drawing ? "抽取中..." : "再点一下，抽具体饭店"}
              </button>
              <button
                type="button"
                disabled={drawing}
                onClick={() => handleDecide("group", false)}
                className="m3-btn-outlined py-3.5 px-4 text-xs cursor-pointer"
              >
                重抽大区
              </button>
            </div>
          </div>
        ) : (
          <div className="flex justify-center">
            <button
              type="button"
              disabled={drawing || groupIds.length === 0}
              onClick={() => handleDecide("group", false)}
              className="m3-btn-tonal w-full py-3.5 px-6 text-sm inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <Dices className={`w-4 h-4 ${drawing ? "animate-spin" : ""}`} />
              {drawing ? "抽取中..." : "一个人？直接随"}
            </button>
          </div>
        )}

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
      </section>

      {/* Group Selection */}
      <section className="m3-card p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold flex items-center gap-1.5">
            <MapPin className="w-4 h-4" style={{ color: "var(--md-primary)" }} />
            大区域（默认 4 个）
          </h3>
          <button
            type="button"
            onClick={resetConditions}
            className="text-xs font-semibold inline-flex items-center gap-1 px-2.5 py-1 rounded-full cursor-pointer"
            style={{
              color: "var(--md-on-primary-container)",
              backgroundColor: "var(--md-primary-container)",
            }}
          >
            <RotateCcw className="w-3 h-3" />
            重置条件
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {zones.map((z) => {
            const active = groupIds.includes(z.id);
            return (
              <button
                key={z.id}
                type="button"
                onClick={() => toggleGroup(z.id)}
                className={`px-3 py-1.5 text-xs font-medium cursor-pointer ${
                  active ? "m3-chip-active" : "m3-chip"
                }`}
              >
                {z.name}
                <span className="opacity-65 ml-1">{z.restaurantCount ?? 0}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Likes / Dislikes / NoExplore */}
      <section className="m3-card p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold">本轮条件</h3>
          <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={excludePersonalBlacklist}
              onChange={(e) => setExcludePersonalBlacklist(e.target.checked)}
              className="w-4 h-4 cursor-pointer"
              style={{ accentColor: "var(--md-primary)" }}
            />
            <span style={{ color: "var(--md-on-surface-variant)" }}>
              个人拉黑 ({personalBlacklistCount})
            </span>
          </label>
        </div>

        <ConditionPicker
          userId={user.id}
          restaurants={restaurants}
          likes={likes}
          dislikes={dislikes}
          noExplore={noExplore}
          onChange={(next) => {
            setLikes(next.likes);
            setDislikes(next.dislikes);
            setNoExplore(next.noExplore);
            setDrawnIds([]);
            setLockedGroupId(null);
            setGroupStage(null);
          }}
        />
      </section>
    </div>
  );
}
