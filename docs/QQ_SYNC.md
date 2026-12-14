# QQ 群聊同步

先部署网站，再更新机器人。沿用 SITE_SHARED_SECRET 和现有 SQLite 文件。启动时自动创建事件表和按房间累计的广播计数。反向代理需对事件流关闭缓存、压缩和响应缓冲，并允许超过 15 秒的读取间隔。机器人可用 SITE_API_ORIGIN 直连网站，无需入站端口。

## 身份和快照

所有接口要求 X-Bot-Secret。授权轮询成功后新增 userId。旧令牌可用 GET /api/bot/v1/me 携带 Authorization Bearer 令牌获取同一 userId。房间快照新增 members[].userId 和 roomId。roomId 由房号和创建时间构成，客户端应将它视为不可拆分的字符串。

GET /api/bot/v1/events/rooms/{roomId} 使用服务身份，参数须 URL 编码。返回 {room}，与查房格式一致，viewer 权限和加入状态均为 false。迁移旧绑定时也接受四位房号。房间不存在返回 404，已关闭返回 410。仅限受信任的机器人服务调用，禁止把密钥下发给浏览器。

## 事件订阅

GET /api/bot/v1/events 返回 UTF-8 SSE，每 15 秒心跳一次。请求可带 Last-Event-ID。没有游标或游标超出保留范围时，先发送 reset 和当前游标，客户端应同步现有绑定，不补发历史邀请。正常恢复时按 id 递增重放，保留 24 小时。客户端持久化待处理任务后再确认游标。

```text
id: 123
event: room.updated
data: {"id":123,"type":"room.updated","roomId":"AB23:2026-12-14T00:00:00.000Z","code":"AB23","version":4,"createdAt":1797206400000}
```

createdAt 为毫秒时间戳。普通更新为 room.updated，抽区和抽店分别为 room.group_drawn、room.restaurant_drawn。主动关闭、删除或过期产生 room.closed。房间版本写入和事件同事务。机器人保持连接时网站定期检查过期房间。

同一房间第 10 条成功写入的摇人记录触发一次 room.broadcast，要求房间仍在等待开奖。计数包含升级前的历史记录，已达到阈值的旧房间不会重新广播。客户端 combo 仅供原有页面交互使用。
