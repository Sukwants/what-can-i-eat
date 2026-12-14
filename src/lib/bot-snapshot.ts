import { listRestaurants, listZones } from "./queries";
import type {
  BotRoomDrawState,
  BotRoomGroup,
  BotRoomMemberSummary,
  BotRoomResultRestaurant,
  BotRoomSnapshot,
  Restaurant,
  RoomDetail,
  UserPublic,
  Zone,
} from "./types";

function buildTokenLabelMap(restaurants: Restaurant[]): Map<string, string> {
  const map = new Map<string, string>();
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
}

function summarizeConditionTokens(
  tokens: string[],
  labelMap: Map<string, string>
): string[] {
  return tokens.slice(0, 2).map((t) => labelMap.get(t) ?? t);
}

function normalizeMemberRegion(region: string): string {
  const trimmed = region.trim();
  if (!trimmed || trimmed === "未设置") return "";
  return trimmed;
}

/**
 * 将网站内部 RoomDetail 投影为 Bot API v1 约定的房间快照格式。
 */
export function toBotRoomSnapshot(
  room: RoomDetail,
  viewer: UserPublic | null,
  zones: Zone[] = listZones(),
  restaurants: Restaurant[] = listRestaurants()
): BotRoomSnapshot {
  const groups: BotRoomGroup[] = zones.map((z) => ({
    id: z.id,
    name: z.name,
  }));
  const validGroupIdSet = new Set(groups.map((g) => g.id));
  const groupIds = room.groupIds.filter((id) => validGroupIdSet.has(id));

  const labelMap = buildTokenLabelMap(restaurants);
  const viewerMember = room.members.find((m) => m.userId === viewer?.id) ?? null;

  const members: BotRoomMemberSummary[] = room.members.map((m) => ({
    userId: m.userId,
    username: m.username,
    region: normalizeMemberRegion(m.region),
    isHost: m.isHost,
    ready: m.ready,
    likes: summarizeConditionTokens(m.likes, labelMap),
    dislikes: summarizeConditionTokens(m.dislikes, labelMap),
    blacklistCount: m.personalBlacklistIds.length,
    noExplore: m.noExplore,
  }));

  const lockedGroupId =
    room.drawState.lockedGroupId &&
    validGroupIdSet.has(room.drawState.lockedGroupId)
      ? room.drawState.lockedGroupId
      : null;

  const drawState: BotRoomDrawState = {
    lockedGroupId,
    ...(typeof room.drawState.groupCandidateCount === "number"
      ? { groupCandidateCount: room.drawState.groupCandidateCount }
      : {}),
    exhausted: Boolean(room.drawState.exhausted),
    egg: room.drawState.egg === "kfc" ? "kfc" : null,
    relaxNotes: Array.isArray(room.drawState.relaxNotes)
      ? room.drawState.relaxNotes
      : [],
  };

  let resultRestaurant: BotRoomResultRestaurant | null = null;
  let resultReason: string | null = null;
  if (room.status !== "open" && room.resultRestaurant) {
    resultRestaurant = {
      name: room.resultRestaurant.name,
      zoneName: room.resultRestaurant.zoneName,
      note: room.resultRestaurant.note ? room.resultRestaurant.note : null,
    };
    resultReason = room.resultReason ?? null;
  }

  return {
    roomId: room.code + ":" + room.createdAt,
    code: room.code,
    version: room.version,
    hostUsername: room.hostUsername,
    status: room.status,
    drawCount: room.drawCount,
    remainingCount: Math.max(0, Math.floor(room.remainingCount)),
    totalCount: Math.max(0, Math.floor(room.totalCount)),
    groups,
    groupIds,
    viewer: {
      canManage: room.hostUserId === viewer?.id || viewer?.role === "admin",
      joined: Boolean(viewerMember),
      ready: viewerMember ? viewerMember.ready : false,
    },
    members,
    drawState,
    resultRestaurant,
    resultReason,
  };
}
