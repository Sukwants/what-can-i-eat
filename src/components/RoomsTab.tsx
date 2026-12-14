"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  Dices,
  DoorOpen,
  MapPin,
  Megaphone,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Users,
  Wifi,
} from "lucide-react";
import { BlackScoldModal } from "./BlackScoldModal";
import { BloodRedModal } from "./BloodRedModal";
import { CheckinModal } from "./CheckinModal";
import { ConditionPicker } from "./ConditionPicker";
import { createRapidClickState, recordRapidClick } from "@/lib/rapid-click";
import type {
  Restaurant,
  RoomDetail,
  RoomSummary,
  UserPublic,
  Zone,
} from "@/lib/types";

interface RoomsTabProps {
  user: UserPublic;
  zones: Zone[];
  restaurants: Restaurant[];
  activeCode: string | null;
  onActiveCodeChange: (code: string | null) => void;
  onRefreshData: () => Promise<void>;
  onOpenRestaurant: (restaurantId: string) => void;
}

export function RoomsTab({
  user,
  zones,
  restaurants,
  activeCode,
  onActiveCodeChange,
  onRefreshData,
  onOpenRestaurant,
}: RoomsTabProps) {
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [room, setRoom] = useState<RoomDetail | null>(null);
  const [joinCodeInput, setJoinCodeInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [checkedIn, setCheckedIn] = useState(false);
  const [checkinOpen, setCheckinOpen] = useState(false);
  const [bloodRedOpen, setBloodRedOpen] = useState(false);
  const [seenExhaustedDraw, setSeenExhaustedDraw] = useState<number>(0);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [roomCombo, setRoomCombo] = useState(0);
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

  const [draftLikes, setDraftLikes] = useState<string[]>(
    () => user.defaultConditions?.likes ?? []
  );
  const [draftDislikes, setDraftDislikes] = useState<string[]>(
    () => user.defaultConditions?.dislikes ?? []
  );
  const [draftNoExplore, setDraftNoExplore] = useState<boolean>(
    () => user.defaultConditions?.noExplore ?? false
  );

  useEffect(() => {
    setDraftLikes(user.defaultConditions?.likes ?? []);
    setDraftDislikes(user.defaultConditions?.dislikes ?? []);
    setDraftNoExplore(user.defaultConditions?.noExplore ?? false);
  }, [activeCode, user.defaultConditions]);

  type MemberPatch = {
    excludedZoneIds?: string[];
    excludedRestaurantIds?: string[];
    excludedTags?: string[];
    likes?: string[];
    dislikes?: string[];
    noExplore?: boolean;
    groupIds?: string[];
    ready?: boolean;
  };
  const patchingRef = useRef(false);
  const queuedPatchRef = useRef<MemberPatch | null>(null);
  const optimisticPatchRef = useRef<MemberPatch>({});

  const applyServerRoom = useCallback(
    (serverRoom: RoomDetail) => {
      const pending = optimisticPatchRef.current;
      const hasPending =
        patchingRef.current ||
        queuedPatchRef.current !== null ||
        Object.keys(pending).length > 0;
      if (!hasPending) {
        setRoom(serverRoom);
        return;
      }
      setRoom({
        ...serverRoom,
        groupIds: pending.groupIds ?? serverRoom.groupIds,
        members: serverRoom.members.map((m) =>
          m.userId === user.id
            ? {
                ...m,
                likes: pending.likes ?? m.likes,
                dislikes: pending.dislikes ?? m.dislikes,
                noExplore: pending.noExplore ?? m.noExplore,
                ready: pending.ready ?? m.ready,
              }
            : m
        ),
      });
    },
    [user.id]
  );

  const loadLobby = useCallback(async () => {
    try {
      const res = await fetch("/api/rooms");
      if (res.ok) {
        const data = await res.json();
        setRooms(data.rooms ?? []);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!activeCode) {
      loadLobby();
    }
  }, [activeCode, loadLobby]);

  useEffect(() => {
    patchingRef.current = false;
    queuedPatchRef.current = null;
    optimisticPatchRef.current = {};
    if (!activeCode) {
      setRoom(null);
      setConnected(false);
      return;
    }

    let cancelled = false;
    let es: EventSource | null = null;

    async function viewAndSubscribe() {
      setError(null);
      setCheckedIn(false);
      try {
        const res = await fetch(`/api/rooms/${activeCode}`);
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setError(data.error || "无法查看房间");
          onActiveCodeChange(null);
          return;
        }
        setRoom(data.room);

        es = new EventSource(`/api/rooms/${activeCode}/stream`);
        es.onopen = () => {
          if (!cancelled) setConnected(true);
        };
        es.onmessage = (evt) => {
          try {
            const payload = JSON.parse(evt.data);
            if (payload.type === "room" && payload.room) {
              applyServerRoom(payload.room);
            }
          } catch {
            // ignore
          }
        };
        es.onerror = () => {
          if (!cancelled) setConnected(false);
        };
      } catch {
        if (!cancelled) setError("加载房间失败");
      }
    }

    viewAndSubscribe();
    return () => {
      cancelled = true;
      if (es) es.close();
    };
  }, [activeCode, onActiveCodeChange, applyServerRoom]);

  const myMember = useMemo(
    () => room?.members.find((m) => m.userId === user.id) ?? null,
    [room, user.id]
  );

  const tokenLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const z of zones) {
      map.set(z.id, z.name);
    }
    for (const r of restaurants) {
      map.set(r.id, r.name);
      if (r.kind === "canteen") {
        for (const w of r.windows) {
          if (w.floorId && !map.has(w.floorId)) {
            map.set(w.floorId, `${r.name} ${w.floorLabel || w.floorId}`);
          }
          map.set(w.id, w.name);
        }
      }
    }
    return map;
  }, [zones, restaurants]);

  const formatConditionList = useCallback(
    (tokens: string[], maxItems = 2) => {
      const labels = tokens.map((t) => tokenLabelMap.get(t) ?? t);
      if (labels.length <= maxItems) return labels.join("、");
      return `${labels.slice(0, maxItems).join("、")} 等${labels.length}项`;
    },
    [tokenLabelMap]
  );

  useEffect(() => {
    if (
      room &&
      room.drawState?.exhausted &&
      room.drawCount > 0 &&
      room.drawCount !== seenExhaustedDraw
    ) {
      setSeenExhaustedDraw(room.drawCount);
      setBloodRedOpen(true);
    }
  }, [room, seenExhaustedDraw]);

  async function handleCreateRoom(withBroadcast: boolean) {
    setLoading(true);
    setError(null);
    try {
      const endpoint = withBroadcast ? "/api/broadcast" : "/api/rooms";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: withBroadcast ? JSON.stringify({ message: "吃什么？" }) : undefined,
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "创建失败");
        return;
      }
      setRoom(data.room);
      onActiveCodeChange(data.room.code);
    } catch {
      setError("网络错误");
    } finally {
      setLoading(false);
    }
  }

  async function handleJoinByCode(e: React.FormEvent) {
    e.preventDefault();
    const code = joinCodeInput.trim().toUpperCase();
    if (code.length !== 4) {
      setError("请输入 4 位房间码");
      return;
    }
    setJoinCodeInput("");
    onActiveCodeChange(code);
  }

  async function flushMemberPatches(code: string) {
    if (patchingRef.current) return;
    patchingRef.current = true;
    try {
      while (queuedPatchRef.current) {
        const batch = queuedPatchRef.current;
        queuedPatchRef.current = null;
        const res = await fetch(`/api/rooms/${code}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(batch),
        });
        const data = await res.json();
        if (res.ok && data.room) {
          if (!queuedPatchRef.current) {
            optimisticPatchRef.current = {};
            setRoom(data.room);
          } else {
            applyServerRoom(data.room);
          }
        } else {
          optimisticPatchRef.current = {};
          setError(data.error || "更新失败");
          // 重新拉取房间状态以回滚失败的乐观更新
          const fresh = await fetch(`/api/rooms/${code}`).catch(() => null);
          if (fresh?.ok) {
            const fd = await fresh.json().catch(() => null);
            if (fd?.room) setRoom(fd.room);
          }
          break;
        }
      }
    } catch {
      optimisticPatchRef.current = {};
      setError("同步失败");
    } finally {
      patchingRef.current = false;
      if (queuedPatchRef.current) {
        void flushMemberPatches(code);
      }
    }
  }

  function patchMyMember(patch: MemberPatch) {
    if (!room) return;
    setError(null);

    // 立即乐观更新本地 UI，保证连续点选/取消丝滑无覆盖
    optimisticPatchRef.current = { ...optimisticPatchRef.current, ...patch };
    queuedPatchRef.current = { ...(queuedPatchRef.current ?? {}), ...patch };

    setRoom((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        groupIds: patch.groupIds ?? prev.groupIds,
        members: prev.members.map((m) =>
          m.userId === user.id
            ? {
                ...m,
                likes: patch.likes ?? m.likes,
                dislikes: patch.dislikes ?? m.dislikes,
                noExplore: patch.noExplore ?? m.noExplore,
                ready: patch.ready ?? m.ready,
              }
            : m
        ),
      };
    });

    void flushMemberPatches(room.code);
  }

  function toggleGroup(groupId: string) {
    if (!room) return;
    const next = room.groupIds.includes(groupId)
      ? room.groupIds.filter((x) => x !== groupId)
      : [...room.groupIds, groupId];
    if (next.length === 0) return;
    patchMyMember({ groupIds: next });
  }

  async function handleDraw(stage: "group" | "place", redraw = false) {
    if (!room) return;
    setDrawing(true);
    setError(null);
    setCheckedIn(false);
    try {
      const res = await fetch(`/api/rooms/${room.code}/draw`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage, redraw }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "开奖失败");
        return;
      }
      setRoom(data.room);
    } catch {
      setError("网络错误");
    } finally {
      setDrawing(false);
    }
  }

  async function handleCloseRoom() {
    if (!room) return;
    await fetch(`/api/rooms/${room.code}`, { method: "DELETE" });
    onActiveCodeChange(null);
  }

  function handleBroadcastCurrentRoom() {
    if (!room) return;
    const res = recordRapidClick(rapidRef.current);
    if (res.rateLimited) {
      setRoomCombo(0);
      setScoldOpen(true);
      return;
    }
    if (res.cooledDown) {
      setRoomCombo(0);
      setCooldownSec(
        Math.max(1, Math.ceil((res.cooldownUntil - Date.now()) / 1000))
      );
      setError("连点达到 500 次，已关闭连点并拒绝服务 10s");
      if (res.combo >= 500) {
        fetch("/api/broadcast", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            roomCode: room.code,
            message: "吃什么？",
            combo: res.combo,
          }),
        }).catch(() => {});
      }
      return;
    }
    setRoomCombo(res.combo);
    setError(null);

    fetch("/api/broadcast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        roomCode: room.code,
        message: "吃什么？",
        combo: res.combo,
      }),
    })
      .then(async (resp) => {
        if (resp.status === 429) {
          const data = await resp.json().catch(() => ({}));
          const sec = data.retryAfterSec ?? 10;
          rapidRef.current.cooldownUntil = Date.now() + sec * 1000;
          setCooldownSec(sec);
          setRoomCombo(0);
          setError(data.error || "请求过于频繁，请稍后再试");
          return;
        }
        if (!resp.ok) {
          const data = await resp.json().catch(() => ({}));
          setError(data.error || "广播失败");
        }
      })
      .catch(() => setError("网络错误"));
  }

  async function copyRoomInvite() {
    if (!room) return;
    const url = `${window.location.origin}/room/${room.code}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  }

  // ==================== LOBBY ====================
  if (!activeCode || !room) {
    return (
      <div className="space-y-4">
        <section className="m3-card-elevated p-5 space-y-3.5">
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={loading}
              onClick={() => handleCreateRoom(true)}
              className="m3-btn-filled py-3 px-4 text-sm inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Megaphone className="w-4 h-4" />
              广播建房
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => handleCreateRoom(false)}
              className="m3-btn-tonal py-3 px-4 text-sm inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              普通建房
            </button>
          </div>

          <form onSubmit={handleJoinByCode} className="flex items-center gap-2">
            <input
              type="text"
              maxLength={4}
              value={joinCodeInput}
              onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
              placeholder="4 位房间码"
              className="m3-input flex-1 min-w-0 px-4 py-2.5 text-sm font-mono uppercase tracking-widest"
            />
            <button
              type="submit"
              className="m3-btn-outlined px-5 py-2.5 text-sm font-semibold shrink-0 cursor-pointer"
            >
              加入
            </button>
          </form>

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

        <section className="m3-card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold flex items-center gap-1.5">
              <Users className="w-4 h-4" style={{ color: "var(--md-primary)" }} />
              进行中 ({rooms.length})
            </h3>
            <button
              type="button"
              onClick={loadLobby}
              className="text-xs px-2.5 py-1 rounded-full m3-btn-outlined cursor-pointer"
            >
              刷新
            </button>
          </div>

          {rooms.length === 0 ? (
            <div
              className="text-center py-6 text-xs"
              style={{ color: "var(--md-outline)" }}
            >
              暂无活跃房间
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {rooms.map((rm) => (
                <button
                  key={rm.code}
                  type="button"
                  onClick={() => onActiveCodeChange(rm.code)}
                  className="m3-card-tonal p-3.5 text-left hover:opacity-85 transition cursor-pointer flex items-center justify-between gap-3 min-w-0 w-full overflow-hidden"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-base tracking-wider">
                        {rm.code}
                      </span>
                      <span
                        className="text-[11px] px-2 py-0.5 rounded-full font-medium truncate"
                        style={{
                          backgroundColor:
                            rm.status === "drawn"
                              ? "var(--md-primary-container)"
                              : "var(--md-surface-container-lowest)",
                          color:
                            rm.status === "drawn"
                              ? "var(--md-on-primary-container)"
                              : "var(--md-on-surface-variant)",
                        }}
                      >
                        {rm.status === "drawn"
                          ? rm.resultRestaurantName ?? "已开奖"
                          : "筛选中"}
                      </span>
                    </div>
                    <div
                      className="text-xs mt-1"
                      style={{ color: "var(--md-on-surface-variant)" }}
                    >
                      @{rm.hostUsername} · {rm.memberCount} 人 ·{" "}
                      {new Date(rm.updatedAt).toLocaleString("zh-CN", {
                        month: "2-digit",
                        day: "2-digit",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </div>
                  </div>
                  <DoorOpen
                    className="w-5 h-5 shrink-0"
                    style={{ color: "var(--md-primary)" }}
                  />
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    );
  }

  // ==================== LIVE ROOM ====================
  const isHost = room.hostUserId === user.id || user.role === "admin";
  const readyCount = room.members.filter((m) => m.ready).length;

  return (
    <div className="space-y-4">
      <BlackScoldModal open={scoldOpen} onClose={() => setScoldOpen(false)} />

      <BloodRedModal
        open={bloodRedOpen}
        onClose={() => setBloodRedOpen(false)}
      />

      <CheckinModal
        restaurant={checkinOpen ? room.resultRestaurant : null}
        roomCode={room.code}
        onClose={() => setCheckinOpen(false)}
        onSubmitted={async () => {
          setCheckedIn(true);
          await onRefreshData();
        }}
      />

      <section className="m3-card-elevated p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => onActiveCodeChange(null)}
              className="w-9 h-9 rounded-full flex items-center justify-center m3-btn-outlined shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xl font-bold tracking-widest">
                  {room.code}
                </span>
                <span
                  className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full font-medium"
                  style={{
                    backgroundColor: connected
                      ? "var(--md-primary-container)"
                      : "var(--md-surface-container-high)",
                    color: connected
                      ? "var(--md-on-primary-container)"
                      : "var(--md-on-surface-variant)",
                  }}
                >
                  <Wifi className="w-3 h-3" />
                  {connected ? "同步" : "..."}
                </span>
              </div>
              <div
                className="text-xs"
                style={{ color: "var(--md-on-surface-variant)" }}
              >
                候选{" "}
                <strong style={{ color: "var(--md-primary)" }}>
                  {room.remainingCount}
                </strong>{" "}
                / {room.totalCount}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={copyRoomInvite}
              className="m3-btn-tonal px-3 py-2 text-xs inline-flex items-center gap-1 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? "已复制" : "链接"}
            </button>
            {isHost && (
              <button
                type="button"
                onClick={handleCloseRoom}
                className="m3-btn-outlined p-2 text-xs cursor-pointer"
                title="关闭房间"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Synced Result */}
        {room.resultRestaurant && (
          <div
            key={`${room.resultRestaurant.id}-${room.drawCount}`}
            className="animate-pop-in rounded-3xl p-4 sm:p-5 space-y-3"
            style={{
              backgroundColor: "var(--md-primary-container)",
              color: "var(--md-on-primary-container)",
            }}
          >
            {room.drawState?.egg === "kfc" && (
              <div className="text-xs font-bold inline-flex items-center gap-1">
                <Sparkles className="w-3.5 h-3.5" />
                疯狂星期四彩蛋！
              </div>
            )}
            {room.drawState?.relaxNotes?.length > 0 && (
              <div className="text-xs flex items-center gap-1 opacity-90">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                {room.drawState.relaxNotes.join("；")}
              </div>
            )}
            <div className="flex items-baseline justify-between gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => onOpenRestaurant(room.resultRestaurant!.id)}
                className="text-2xl sm:text-3xl font-bold hover:underline cursor-pointer"
              >
                {room.resultRestaurant.name}
              </button>
              <span className="text-xs font-semibold opacity-80">
                {room.resultRestaurant.zoneName}
              </span>
            </div>
            {room.resultReason && (
              <p className="text-xs font-semibold opacity-85">
                {room.resultReason}
              </p>
            )}
            {room.resultRestaurant.note && (
              <p className="text-sm opacity-90">{room.resultRestaurant.note}</p>
            )}
            <div className="flex flex-wrap gap-2 pt-0.5">
              <button
                type="button"
                disabled={checkedIn}
                onClick={() => setCheckinOpen(true)}
                className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {checkedIn ? "已打卡" : "打卡"}
              </button>
              {isHost && (
                <>
                  <button
                    type="button"
                    disabled={drawing}
                    onClick={() => handleDraw("place", true)}
                    className="px-4 py-2 text-xs rounded-full font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    style={{
                      backgroundColor: "var(--md-surface-container-lowest)",
                      color: "var(--md-on-surface)",
                    }}
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${drawing ? "animate-spin" : ""}`}
                    />
                    换一家
                  </button>
                  <button
                    type="button"
                    disabled={drawing}
                    onClick={() => handleDraw("group", false)}
                    className="px-3.5 py-2 text-xs rounded-full font-semibold cursor-pointer opacity-85 hover:opacity-100"
                    style={{
                      backgroundColor: "var(--md-surface-container)",
                      color: "var(--md-on-surface)",
                    }}
                  >
                    重抽大区
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {/* Synced Stage 1: Group Picked */}
        {!room.resultRestaurant && room.drawState?.lockedGroupId && (
          <div
            key={`group-${room.drawState.lockedGroupId}`}
            className="animate-pop-in rounded-3xl p-4 sm:p-5 space-y-3"
            style={{
              backgroundColor: "var(--md-primary-container)",
              color: "var(--md-on-primary-container)",
            }}
          >
            {room.drawState.relaxNotes?.length > 0 && (
              <div className="text-xs flex items-center gap-1 opacity-90">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                {room.drawState.relaxNotes.join("；")}
              </div>
            )}
            <div>
              <div className="text-xs font-semibold opacity-80 inline-flex items-center gap-1 mb-1">
                <MapPin className="w-3.5 h-3.5" />
                第一阶段 · 已选大区
              </div>
              <div className="text-2xl sm:text-3xl font-bold">
                {zones.find((z) => z.id === room.drawState.lockedGroupId)?.name ??
                  room.drawState.lockedGroupId}
              </div>
              {typeof room.drawState.groupCandidateCount === "number" && (
                <p className="text-xs opacity-80 mt-0.5">
                  区内 {room.drawState.groupCandidateCount} 个共同候选
                </p>
              )}
            </div>
            {isHost ? (
              <div className="flex flex-wrap gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={drawing}
                  onClick={() => handleDraw("place", false)}
                  className="m3-btn-filled px-5 py-2.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Dices className={`w-3.5 h-3.5 ${drawing ? "animate-spin" : ""}`} />
                  {drawing ? "抽取中..." : "抽具体饭店"}
                </button>
                <button
                  type="button"
                  disabled={drawing}
                  onClick={() => handleDraw("group", false)}
                  className="px-4 py-2.5 text-xs rounded-full font-semibold cursor-pointer"
                  style={{
                    backgroundColor: "var(--md-surface-container-lowest)",
                    color: "var(--md-on-surface)",
                  }}
                >
                  重抽大区
                </button>
              </div>
            ) : (
              <p className="text-xs opacity-80">等待房主抽取具体饭店...</p>
            )}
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

        {!room.resultRestaurant && (
          <div className="space-y-4">
            <div className="flex flex-col items-center py-1">
              <button
                type="button"
                disabled={cooldownSec > 0}
                onClick={handleBroadcastCurrentRoom}
                className="m3-btn-filled w-40 h-40 sm:w-44 sm:h-44 rounded-full flex flex-col items-center justify-center gap-1.5 shadow-lg cursor-pointer"
                title="向全网在线同学广播当前房间"
              >
                <Megaphone className="w-8 h-8" />
                <span className="text-xl font-black tracking-wide">
                  {cooldownSec > 0
                    ? `冷却 ${cooldownSec}s`
                    : `吃什么${roomCombo > 1 ? ` ×${roomCombo}` : ""}`}
                </span>
              </button>
              <p className="mt-2 text-xs opacity-75">同一房间累计摇人 10 次，房间卡片（含成员偏好）将同步到接收广播的 QQ 群。</p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (!myMember) {
                  patchMyMember({
                    likes: draftLikes,
                    dislikes: draftDislikes,
                    noExplore: draftNoExplore,
                    ready: true,
                  });
                } else {
                  patchMyMember({ ready: !myMember.ready });
                }
              }}
              className={`${
                myMember?.ready ? "m3-btn-success" : "m3-btn-outlined"
              } w-full py-3 px-4 text-sm inline-flex items-center justify-center gap-1.5 cursor-pointer`}
            >
              <CheckCircle2 className="w-4 h-4" />
              {!myMember
                ? "加入并就绪"
                : myMember.ready
                ? "已就绪（点击取消）"
                : "点击就绪"}
            </button>
            {!room.drawState?.lockedGroupId && (
              <p
                className="text-center text-xs"
                style={{ color: "var(--md-on-surface-variant)" }}
              >
                {room.members.length <= 1
                  ? `当前 ${room.members.length} 人 · 人数 > 1 且全员就绪后自动开奖`
                  : `已就绪 ${readyCount}/${room.members.length} · 全员就绪后自动开奖`}
              </p>
            )}
          </div>
        )}
      </section>

      {/* Members */}
      <section className="m3-card p-4 space-y-2.5">
        <h3 className="text-sm font-bold flex items-center gap-1.5">
          <Users className="w-4 h-4" style={{ color: "var(--md-primary)" }} />
          成员 ({room.members.length})
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {room.members.map((m) => {
            const likesSummary =
              m.likes.length > 0
                ? `想吃: ${formatConditionList(m.likes)}`
                : "想吃 0";
            const dislikesSummary =
              m.dislikes.length > 0
                ? `不吃: ${formatConditionList(m.dislikes)}`
                : "不吃 0";
            const fullTitle = [
              m.likes.length > 0
                ? `想吃: ${m.likes.map((t) => tokenLabelMap.get(t) ?? t).join("、")}`
                : "想吃 0",
              m.dislikes.length > 0
                ? `不吃: ${m.dislikes.map((t) => tokenLabelMap.get(t) ?? t).join("、")}`
                : "不吃 0",
              m.personalBlacklistIds.length > 0
                ? `拉黑 ${m.personalBlacklistIds.length}`
                : null,
              m.noExplore ? "只去熟店" : null,
            ]
              .filter(Boolean)
              .join(" · ");

            return (
              <div
                key={m.userId}
                className="rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 min-w-0 overflow-hidden"
                style={{ backgroundColor: "var(--md-surface-container)" }}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-sm font-semibold truncate">
                      {m.username}
                    </span>
                    {m.isHost && (
                      <Crown
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: "var(--md-primary)" }}
                      />
                    )}
                    <span
                      className="text-[11px] px-2 py-0.5 rounded-full shrink-0"
                      style={{
                        backgroundColor: "var(--md-surface-container-lowest)",
                        color: "var(--md-on-surface-variant)",
                      }}
                    >
                      {m.region}
                    </span>
                  </div>
                  <div
                    className="text-[11px] mt-0.5 truncate"
                    style={{ color: "var(--md-on-surface-variant)" }}
                    title={fullTitle}
                  >
                    {likesSummary} · {dislikesSummary}
                    {m.personalBlacklistIds.length > 0
                      ? ` · 拉黑 ${m.personalBlacklistIds.length}`
                      : ""}
                    {m.noExplore ? " · 只去熟店" : ""}
                  </div>
                </div>
                <span
                  className="text-xs font-semibold px-2.5 py-1 rounded-full shrink-0"
                  style={{
                    backgroundColor: m.ready
                      ? "var(--md-tertiary-container)"
                      : "var(--md-surface-container-highest)",
                    color: m.ready
                      ? "var(--md-on-tertiary-container)"
                      : "var(--md-on-surface-variant)",
                  }}
                >
                  {m.ready ? "已就绪" : "选择中"}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      {/* Room Group Selection & Conditions (hidden once restaurant is decided) */}
      {!room.resultRestaurant && (
        <>
          <section className="m3-card p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold flex items-center gap-1.5">
                <MapPin className="w-4 h-4" style={{ color: "var(--md-primary)" }} />
                参与大区域（{room.groupIds.length}）
              </h3>
              {!isHost && (
                <span
                  className="text-[11px]"
                  style={{ color: "var(--md-outline)" }}
                >
                  仅房主可改
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {zones.map((z) => {
                const active = room.groupIds.includes(z.id);
                return (
                  <button
                    key={z.id}
                    type="button"
                    disabled={!isHost}
                    onClick={() => toggleGroup(z.id)}
                    className={`px-3 py-1.5 text-xs font-medium ${
                      isHost ? "cursor-pointer" : "cursor-default opacity-80"
                    } ${active ? "m3-chip-active" : "m3-chip"}`}
                  >
                    {z.name}
                    <span className="opacity-65 ml-1">{z.restaurantCount ?? 0}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="m3-card p-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold">我的本轮条件</h3>
              {!myMember && (
                <span
                  className="text-[11px]"
                  style={{ color: "var(--md-outline)" }}
                >
                  尚未加入，填好后点上方「加入并就绪」
                </span>
              )}
            </div>
            <ConditionPicker
              userId={user.id}
              restaurants={restaurants}
              likes={myMember ? myMember.likes : draftLikes}
              dislikes={myMember ? myMember.dislikes : draftDislikes}
              noExplore={myMember ? myMember.noExplore : draftNoExplore}
              onChange={(next) => {
                if (myMember) {
                  patchMyMember({
                    likes: next.likes,
                    dislikes: next.dislikes,
                    noExplore: next.noExplore,
                  });
                } else {
                  setDraftLikes(next.likes);
                  setDraftDislikes(next.dislikes);
                  setDraftNoExplore(next.noExplore);
                }
              }}
            />
          </section>
        </>
      )}
    </div>
  );
}
