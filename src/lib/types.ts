export type UserRole = "admin" | "user";

export interface RoundConditionDefaults {
  likes: string[];
  dislikes: string[];
  noExplore: boolean;
  excludedZoneIds: string[];
  excludedRestaurantIds: string[];
  excludedTags: string[];
}

export interface UserPublic {
  id: string;
  username: string;
  role: UserRole;
  region: string;
  createdAt: string;
  defaultConditions?: RoundConditionDefaults;
}

export interface UserWithToken extends UserPublic {
  token: string;
}

export interface Zone {
  id: string;
  name: string;
  description: string;
  sortOrder: number;
  defaultSelected?: boolean;
  createdAt: string;
  restaurantCount?: number;
}

export interface RestaurantWindow {
  id: string;
  restaurantId: string;
  name: string;
  floorId: string | null;
  floorLabel: string;
  tags: string[];
  note: string;
}

export interface PublicUserBadge {
  userId: string;
  username: string;
  region: string;
  createdAt: string;
}

export interface RestaurantComment {
  id: string;
  restaurantId: string;
  userId: string;
  username: string;
  userRegion: string;
  content: string;
  createdAt: string;
}

export interface Restaurant {
  id: string;
  zoneId: string;
  zoneName: string;
  name: string;
  kind: "canteen" | "restaurant";
  area: string;
  tags: string[];
  note: string;
  windows: RestaurantWindow[];
  headRevisionId: string | null;
  createdAt: string;
  updatedAt: string;
  favorites: PublicUserBadge[];
  blacklists: PublicUserBadge[];
  recentCheckins: PublicUserBadge[];
  commentCount: number;
  revisionCount: number;
}

export interface RestaurantDetail extends Restaurant {
  comments: RestaurantComment[];
}

export interface RestaurantRevision {
  id: string;
  restaurantId: string;
  parentId: string | null;
  revertedFromId: string | null;
  zoneId: string;
  zoneName: string;
  name: string;
  tags: string[];
  note: string;
  message: string;
  authorId: string | null;
  authorUsername: string;
  createdAt: string;
  isHead: boolean;
}

export interface RoomMemberState {
  userId: string;
  username: string;
  region: string;
  isHost: boolean;
  ready: boolean;
  personalBlacklistIds: string[];
  excludedZoneIds: string[];
  excludedRestaurantIds: string[];
  excludedTags: string[];
  likes: string[];
  dislikes: string[];
  noExplore: boolean;
  joinedAt: string;
}

export interface RoomDrawState {
  drawnIds: string[];
  lockedGroupId: string | null;
  groupCandidateCount?: number;
  exhausted: boolean;
  egg: "kfc" | null;
  relaxLevel: 0 | 1 | 2;
  relaxNotes: string[];
  likeCount: number;
}

export interface RoomDetail {
  code: string;
  version: number;
  hostUserId: string;
  hostUsername: string;
  status: "open" | "drawn" | "closed";
  drawCount: number;
  groupIds: string[];
  drawState: RoomDrawState;
  resultRestaurant: Restaurant | null;
  resultReason: string | null;
  members: RoomMemberState[];
  mergedExcludedZoneIds: string[];
  mergedExcludedRestaurantIds: string[];
  mergedExcludedTags: string[];
  remainingCount: number;
  totalCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface RoomSummary {
  code: string;
  hostUsername: string;
  status: "open" | "drawn" | "closed";
  memberCount: number;
  resultRestaurantName: string | null;
  updatedAt: string;
}

export interface BotRoomGroup {
  id: string;
  name: string;
}

export interface BotRoomViewer {
  canManage: boolean;
  joined: boolean;
  ready: boolean;
}

export interface BotRoomMemberSummary {
  userId: string;
  username: string;
  region: string;
  isHost: boolean;
  ready: boolean;
  likes: string[];
  dislikes: string[];
  blacklistCount: number;
  noExplore: boolean;
}

export interface BotRoomDrawState {
  lockedGroupId: string | null;
  groupCandidateCount?: number;
  exhausted: boolean;
  egg: "kfc" | null;
  relaxNotes: string[];
}

export interface BotRoomResultRestaurant {
  name: string;
  zoneName: string;
  note: string | null;
}

export interface BotRoomSnapshot {
  roomId: string;
  code: string;
  version: number;
  hostUsername: string;
  status: "open" | "drawn" | "closed";
  drawCount: number;
  remainingCount: number;
  totalCount: number;
  groups: BotRoomGroup[];
  groupIds: string[];
  viewer: BotRoomViewer;
  members: BotRoomMemberSummary[];
  drawState: BotRoomDrawState;
  resultRestaurant: BotRoomResultRestaurant | null;
  resultReason: string | null;
}

export interface BotTokenSummary {
  id: string;
  label: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
}

export interface MealBroadcast {
  id: string;
  roomCode: string;
  userId: string;
  username: string;
  userRegion: string;
  message: string;
  combo?: number;
  createdAt: string;
}

export interface UserCheckin {
  id: string;
  restaurantId: string;
  restaurantName: string;
  zoneName: string;
  kind: "canteen" | "restaurant";
  windowId: string | null;
  windowName: string | null;
  rating: number | null;
  mealDate: string;
  roomCode: string | null;
  createdAt: string;
}
