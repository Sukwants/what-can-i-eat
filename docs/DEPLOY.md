# 部署与基础设施说明

## 1. 线上环境分配

| 配置项 | 值 | 说明 |
|---|---|---|
| 服务器 | `root@36.151.145.113` | Ubuntu 22.04，Node `v24.13.1`、pnpm `10.30.1`、Nginx、systemd |
| 域名 | `eat.jeefy.top` | 与现有 `*.jeefy.top` 子域名保持一致 |
| 应用监听端口 | `127.0.0.1:3200` | 仅监听本机回环地址，由 Nginx 反代对外提供服务 |
| Nginx 配置文件 | `/etc/nginx/sites-available/eat` | 已软链至 `/etc/nginx/sites-enabled/eat` 并通过 `nginx -t` 重载生效 |
| 部署目录 | `/srv/what-can-i-eat` | 应用代码与 SQLite 数据目录（`/srv/what-can-i-eat/data/eat.db`） |
| 进程守护 | `what-can-i-eat.service` | systemd 常驻服务，开机自启与异常自动重启 |

## 2. 初始管理员与环境变量

| 变量名 | 默认值 | 说明 |
|---|---|---|
| `EAT_ADMIN_TOKEN` | `admin-eat-2026` | 首次初始化空数据库时为 `admin` 账号设置的初始 Token（可在登录后于管理后台重置） |
| `EAT_DB_PATH` | `./data/eat.db` | SQLite 数据库文件路径（开启 WAL 模式与外键约束） |
| `PORT` | `3200` | Next.js 生产服务监听端口 |
| `SITE_SHARED_SECRET` | （可选，启用 Bot API 必填） | QQ 机器人与网站共享的 32 字节密钥（64 位小写十六进制），用于校验 `X-Bot-Secret` 及签发回调签名 |
| `BOT_CALLBACK_URL` | （可选，启用 Bot 授权必填） | 机器人侧固定回调地址（如 `https://bot.example.com/auth/callback`），用于交付授权令牌 |
| `SITE_PUBLIC_ORIGIN` | （可选，默认按请求头推断） | 网站对外完整源站（如 `https://eat.jeefy.top`），用于生成 `/bot/authorize/{ticket}` 授权链接 |

## 3. 已完成的 Nginx 配置

- 同时监听 `80` 和 `443 ssl`，`server_name` 为 `eat.jeefy.top`。
- 保留 `/.well-known/acme-challenge/` 供 Certbot HTTP-01 验证使用。
- 普通路径 `/` 支持 HTTP/1.1 与 WebSocket 升级头；`/api/` 路径已关闭代理缓冲（`proxy_buffering off`）并放宽读超时，完整支持多人房间 SSE 实时推送。
- 443 端口当前临时复用 `/etc/letsencrypt/live/blog.jeefy.top/` 证书（兼容 Cloudflare 回源）。

## 4. 域名与 HTTPS 上线待办

1. **添加 DNS 解析**：在域名 DNS 添加 `eat.jeefy.top` 的 `A` 记录指向 `36.151.145.113`。
2. **签发独立 SSL 证书**（DNS 生效后在服务器执行）：
   ```bash
   certbot --nginx -d eat.jeefy.top
   ```

## 5. 服务器手动更新命令

```bash
cd /srv/what-can-i-eat
git pull --ff-only
pnpm install --frozen-lockfile
pnpm build
systemctl restart what-can-i-eat
systemctl status what-can-i-eat --no-pager
```
