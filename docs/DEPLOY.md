# 部署与基础设施说明

## 1. 线上环境分配

| 配置项 | 值 | 说明 |
|---|---|---|
| 服务器 | `root@36.151.145.113` | Ubuntu 22.04，Node `v24.13.1`、pnpm `10.30.1`、Nginx、systemd |
| 线上地址 | `https://eat.jeefy.top` | 已完成 DNS 解析与 HTTPS 接入，正式运行中 |
| 应用监听端口 | `127.0.0.1:3200` | 仅监听本机回环地址，由 Nginx 反代对外提供服务 |
| Nginx 配置文件 | `/etc/nginx/sites-available/eat` | 已软链至 `/etc/nginx/sites-enabled/eat` 并生效 |
| 部署目录 | `/srv/what-can-i-eat` | 应用代码与 SQLite 数据目录（`/srv/what-can-i-eat/data/eat.db`） |
| 环境变量文件 | `/etc/what-can-i-eat.env` | 权限 `600`（仅 `root` 可读），由 systemd `EnvironmentFile` 加载 |
| 进程守护 | `what-can-i-eat.service` | systemd 常驻服务，开机自启与异常自动重启 |

## 2. 初始管理员与环境变量

| 变量名 | 默认值 | 说明 |
|---|---|---|
| `EAT_ADMIN_TOKEN` | `admin-eat-2026` | 首次初始化空数据库时为管理员账号设置的初始 Token（可在管理后台重置） |
| `EAT_DB_PATH` | `./data/eat.db` | SQLite 数据库文件路径（开启 WAL 模式与外键约束） |
| `PORT` | `3200` | Next.js 生产服务监听端口 |
| `SITE_SHARED_SECRET` | （可选，启用 Bot API 必填） | QQ 机器人与网站共享的 32 字节密钥（64 位小写十六进制），用于校验 `X-Bot-Secret`；未配置时 Bot API 自动 fail-closed，不影响网页端 |
| `SITE_PUBLIC_ORIGIN` | （可选，默认按请求头推断） | 网站对外完整源站（生产环境已设为 `https://eat.jeefy.top`），用于生成 `/bot/authorize/{ticket}` 授权链接 |

`/etc/what-can-i-eat.env` 示例（切勿提交真实密钥至 Git）：

```env
SITE_SHARED_SECRET=<64-char-lowercase-hex>
SITE_PUBLIC_ORIGIN=https://eat.jeefy.top
```

## 3. Nginx 与 systemd 配置要点

- **Nginx**：同时监听 `80` 和 `443 ssl`（`server_name eat.jeefy.top`），保留 `/.well-known/acme-challenge/`；普通路径支持 HTTP/1.1 与 WebSocket 升级头；`/api/` 路径已关闭代理缓冲（`proxy_buffering off`）并放宽读超时，完整支持多人房间与全站广播的 SSE 长连接。
- **systemd**：`/etc/systemd/system/what-can-i-eat.service` 通过 `EnvironmentFile=/etc/what-can-i-eat.env` 注入敏感环境变量（注意：因存在活跃 SSE 长连接，`systemctl restart` 时旧进程等待优雅退出可能耗时较长）。

## 4. 服务器手动更新命令

```bash
cd /srv/what-can-i-eat
git pull --ff-only
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
systemctl restart what-can-i-eat
systemctl status what-can-i-eat --no-pager
```
