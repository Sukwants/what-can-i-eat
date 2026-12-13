"use client";

import { useMemo, useState } from "react";
import { Ban, Compass, Flame, Heart, Search, X } from "lucide-react";
import type { Restaurant } from "@/lib/types";

/** 辣度三态标签不进入普通 ban 位（不吃辣由独立开关控制，避免误 ban「不辣」） */
const SPICY_TAGS = new Set(["辣", "不辣"]);

interface SelectableTarget {
  token: string;
  label: string;
  sub: string;
}

interface ConditionPickerProps {
  userId: string;
  restaurants: Restaurant[];
  likes: string[];
  dislikes: string[];
  noExplore: boolean;
  onChange: (next: {
    likes: string[];
    dislikes: string[];
    noExplore: boolean;
  }) => void;
}

export function ConditionPicker({
  userId,
  restaurants,
  likes,
  dislikes,
  noExplore,
  onChange,
}: ConditionPickerProps) {
  const [mode, setMode] = useState<"like" | "dislike">("like");
  const [query, setQuery] = useState("");
  const [showAllTags, setShowAllTags] = useState(false);

  const { allTags, allTargets } = useMemo(() => {
    const tagCounts = new Map<string, number>();
    const targets: SelectableTarget[] = [];
    const seenFloors = new Set<string>();

    for (const r of restaurants) {
      for (const t of r.tags) {
        tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
      }
      targets.push({
        token: r.id,
        label: r.name,
        sub: r.kind === "canteen" ? `${r.zoneName} · 食堂` : r.zoneName,
      });
      if (r.kind === "canteen") {
        for (const w of r.windows) {
          if (w.floorId && !seenFloors.has(w.floorId)) {
            seenFloors.add(w.floorId);
            targets.push({
              token: w.floorId,
              label: `${r.name} ${w.floorLabel || w.floorId}`,
              sub: "楼层",
            });
          }
          targets.push({
            token: w.id,
            label: w.name,
            sub: `${r.name} 窗口`,
          });
        }
      }
    }

    const sortedTags = Array.from(tagCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([t]) => t);

    return { allTags: sortedTags, allTargets: targets };
  }, [restaurants]);

  const tokenLabel = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of allTargets) map.set(t.token, t.label);
    return (token: string) => map.get(token) ?? `#${token}`;
  }, [allTargets]);

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const tagHits: SelectableTarget[] = allTags
      .filter((t) => t.toLowerCase().includes(q))
      .slice(0, 8)
      .map((t) => ({ token: t, label: `#${t}`, sub: "标签" }));
    const targetHits = allTargets
      .filter(
        (t) =>
          t.label.toLowerCase().includes(q) || t.sub.toLowerCase().includes(q)
      )
      .slice(0, 10);
    return [...tagHits, ...targetHits].slice(0, 12);
  }, [query, allTags, allTargets]);

  /** 互斥切换：加入一侧时自动从另一侧移除，避免所见与所得不一致 */
  function toggleToken(kind: "like" | "dislike", token: string) {
    if (kind === "like") {
      const nextLikes = likes.includes(token)
        ? likes.filter((x) => x !== token)
        : [...likes, token];
      const nextDislikes = dislikes.filter((x) => x !== token);
      onChange({ likes: nextLikes, dislikes: nextDislikes, noExplore });
    } else {
      const alreadyDisliked = dislikes.includes(token);
      if (!alreadyDisliked && token === "不辣") {
        // 「不辣」不允许加入 ban 位，避免误杀全库
        return;
      }
      const nextDislikes = alreadyDisliked
        ? dislikes.filter((x) => x !== token)
        : [...dislikes, token];
      const nextLikes = likes.filter((x) => x !== token);
      onChange({ likes: nextLikes, dislikes: nextDislikes, noExplore });
    }
  }

  const noSpicy = dislikes.includes("辣");
  function toggleNoSpicy(checked: boolean) {
    const nextDislikes = checked
      ? Array.from(new Set([...dislikes, "辣"]))
      : dislikes.filter((x) => x !== "辣");
    const nextLikes = checked ? likes.filter((x) => x !== "辣") : likes;
    onChange({ likes: nextLikes, dislikes: nextDislikes, noExplore });
  }

  const { myFavorites, myBlacklists } = useMemo(
    () => ({
      myFavorites: restaurants.filter((r) =>
        r.favorites.some((f) => f.userId === userId)
      ),
      myBlacklists: restaurants.filter((r) =>
        r.blacklists.some((b) => b.userId === userId)
      ),
    }),
    [restaurants, userId]
  );

  function addAllPreset(kind: "like" | "dislike", ids: string[]) {
    if (ids.length === 0) return;
    if (kind === "like") {
      const nextLikes = Array.from(new Set([...likes, ...ids]));
      const nextDislikes = dislikes.filter((x) => !ids.includes(x));
      onChange({ likes: nextLikes, dislikes: nextDislikes, noExplore });
    } else {
      const nextDislikes = Array.from(new Set([...dislikes, ...ids]));
      const nextLikes = likes.filter((x) => !ids.includes(x));
      onChange({ likes: nextLikes, dislikes: nextDislikes, noExplore });
    }
  }

  const selectableTags = useMemo(
    () =>
      mode === "dislike"
        ? allTags.filter((t) => !SPICY_TAGS.has(t))
        : allTags,
    [allTags, mode]
  );
  const visibleTags = showAllTags ? selectableTags : selectableTags.slice(0, 18);

  return (
    <div className="space-y-3.5">
      {/* Mode Switch + No Explore */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div
          className="inline-flex rounded-full p-1 gap-1"
          style={{ backgroundColor: "var(--md-surface-container)" }}
        >
          <button
            type="button"
            onClick={() => setMode("like")}
            className={`px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition ${
              mode === "like" ? "m3-chip-active" : ""
            }`}
            style={
              mode === "like"
                ? { borderRadius: "9999px" }
                : { color: "var(--md-on-surface-variant)" }
            }
          >
            <Heart className="w-3.5 h-3.5" />
            我想吃
            {likes.length > 0 && <span>({likes.length})</span>}
          </button>
          <button
            type="button"
            onClick={() => setMode("dislike")}
            className="px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition"
            style={
              mode === "dislike"
                ? {
                    backgroundColor: "var(--md-error-container)",
                    color: "var(--md-on-error-container)",
                  }
                : { color: "var(--md-on-surface-variant)" }
            }
          >
            <Ban className="w-3.5 h-3.5" />
            我不吃
            {dislikes.length > 0 && <span>({dislikes.length})</span>}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={noSpicy}
              onChange={(e) => toggleNoSpicy(e.target.checked)}
              className="w-4 h-4 cursor-pointer"
              style={{ accentColor: "var(--md-error)" }}
            />
            <Flame className="w-3.5 h-3.5" style={{ color: "var(--md-error)" }} />
            <span className="font-medium">不吃辣</span>
          </label>
          <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={noExplore}
              onChange={(e) =>
                onChange({ likes, dislikes, noExplore: e.target.checked })
              }
              className="w-4 h-4 cursor-pointer"
              style={{ accentColor: "var(--md-primary)" }}
            />
            <Compass className="w-3.5 h-3.5" style={{ color: "var(--md-primary)" }} />
            <span className="font-medium">只去吃过的店</span>
          </label>
        </div>
      </div>

      {/* Selected likes & dislikes */}
      {(likes.length > 0 || dislikes.length > 0) && (
        <div className="flex flex-wrap gap-1.5">
          {likes.map((t) => (
            <button
              key={`like-${t}`}
              type="button"
              onClick={() => toggleToken("like", t)}
              className="m3-chip-active px-2.5 py-1 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              <Heart className="w-3 h-3" />
              {tokenLabel(t)}
              <X className="w-3 h-3 opacity-70" />
            </button>
          ))}
          {dislikes.map((t) => (
            <button
              key={`dis-${t}`}
              type="button"
              onClick={() => toggleToken("dislike", t)}
              className="m3-chip-excluded px-2.5 py-1 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              {t === "辣" ? (
                <Flame className="w-3 h-3" />
              ) : (
                <Ban className="w-3 h-3" />
              )}
              {t === "辣" ? "不吃辣" : tokenLabel(t)}
              <X className="w-3 h-3 opacity-70" />
            </button>
          ))}
        </div>
      )}

      {/* Search tags / restaurants / canteens / floors / windows */}
      <div className="space-y-2">
        <div className="relative">
          <Search
            className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2"
            style={{ color: "var(--md-outline)" }}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜标签、餐馆、食堂、楼层或窗口..."
            className="m3-input w-full pl-8 pr-3 py-2 text-xs"
          />
        </div>

        {searchResults.length > 0 && (
          <div
            className="rounded-2xl p-2 space-y-1 max-h-48 overflow-y-auto"
            style={{ backgroundColor: "var(--md-surface-container)" }}
          >
            {searchResults.map((item) => {
              const isLiked = likes.includes(item.token);
              const isDisliked = dislikes.includes(item.token);
              return (
                <div
                  key={`${item.sub}-${item.token}`}
                  className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-xl"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">
                      {item.label}
                    </div>
                    <div
                      className="text-[11px]"
                      style={{ color: "var(--md-outline)" }}
                    >
                      {item.sub}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => toggleToken("like", item.token)}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer ${
                        isLiked ? "m3-chip-active" : "m3-chip"
                      }`}
                    >
                      {isLiked ? "已想吃" : "+想吃"}
                    </button>
                    {!SPICY_TAGS.has(item.token) && (
                      <button
                        type="button"
                        onClick={() => toggleToken("dislike", item.token)}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer ${
                          isDisliked ? "m3-chip-excluded" : "m3-chip"
                        }`}
                      >
                        {isDisliked ? "已不吃" : "+不吃"}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Quick Pick: My Favorites (like mode) / My Blacklist (dislike mode) */}
      {mode === "like" ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span
              className="text-[11px] font-semibold"
              style={{ color: "var(--md-on-surface-variant)" }}
            >
              快速选择我的收藏 ({myFavorites.length})
            </span>
            {myFavorites.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  addAllPreset(
                    "like",
                    myFavorites.map((r) => r.id)
                  )
                }
                className="text-[11px] font-semibold cursor-pointer"
                style={{ color: "var(--md-primary)" }}
              >
                全部加入想吃
              </button>
            )}
          </div>
          {myFavorites.length === 0 ? (
            <p className="text-[11px]" style={{ color: "var(--md-outline)" }}>
              暂无收藏店铺，可在「图鉴」里收藏常吃的店
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {myFavorites.map((r) => {
                const active = likes.includes(r.id);
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => toggleToken("like", r.id)}
                    className={`px-2.5 py-1 text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
                      active ? "m3-chip-active" : "m3-chip"
                    }`}
                  >
                    <Heart className="w-3 h-3" />
                    {r.name}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span
              className="text-[11px] font-semibold"
              style={{ color: "var(--md-on-surface-variant)" }}
            >
              快速选择我的黑名单 ({myBlacklists.length})
            </span>
            {myBlacklists.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  addAllPreset(
                    "dislike",
                    myBlacklists.map((r) => r.id)
                  )
                }
                className="text-[11px] font-semibold cursor-pointer"
                style={{ color: "var(--md-error)" }}
              >
                全部加入不吃
              </button>
            )}
          </div>
          {myBlacklists.length === 0 ? (
            <p className="text-[11px]" style={{ color: "var(--md-outline)" }}>
              暂无拉黑店铺，可在「图鉴」里拉黑避雷的店
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {myBlacklists.map((r) => {
                const active = dislikes.includes(r.id);
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => toggleToken("dislike", r.id)}
                    className={`px-2.5 py-1 text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
                      active ? "m3-chip-excluded" : "m3-chip"
                    }`}
                  >
                    <Ban className="w-3 h-3" />
                    {r.name}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Quick Tag Chips (single-mode click, zero misclick) */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span
            className="text-[11px] font-semibold"
            style={{ color: "var(--md-on-surface-variant)" }}
          >
            点击下方标签加入「{mode === "like" ? "我想吃" : "我不吃"}」
          </span>
          {selectableTags.length > 18 && (
            <button
              type="button"
              onClick={() => setShowAllTags((v) => !v)}
              className="text-[11px] font-semibold cursor-pointer"
              style={{ color: "var(--md-primary)" }}
            >
              {showAllTags ? "收起" : `展开全部(${selectableTags.length})`}
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {visibleTags.map((tag) => {
            const liked = likes.includes(tag);
            const disliked = dislikes.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                onClick={() => toggleToken(mode, tag)}
                className={`px-3 py-1.5 text-xs font-medium cursor-pointer inline-flex items-center gap-1 ${
                  disliked
                    ? "m3-chip-excluded"
                    : liked
                    ? "m3-chip-active"
                    : "m3-chip"
                }`}
              >
                {liked && <Heart className="w-3 h-3" />}
                {disliked && <Ban className="w-3 h-3" />}
                #{tag}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
