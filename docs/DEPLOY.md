# 部署指南

本文档说明如何把九宫 Plus 跑起来：本地开发、局域网对战、以及长期运行。

---

## 快速开始

```bash
# 1. 安装依赖（需要 Node 20+ 与 pnpm）
pnpm install

# 2. 起联机服务器（默认 5181 端口）
pnpm --filter @jiugong/server start

# 3. 另开一个终端，起前端
pnpm --filter @jiugong/web dev
```

打开 <http://127.0.0.1:5180> 即可游玩。

---

## 服务器配置

### 优先级

```
命令行参数  >  环境变量  >  配置文件  >  代码默认值
```

### 可用参数

| 命令行 | 环境变量 | 默认值 | 说明 |
|---|---|---|---|
| `--port` | `PORT` | `5181` | 0 = 随机分配并打印实际端口 |
| `--maxSpectators` | `MAX_SPECTATORS` | `10` | 单房间观战上限，0 = 不限 |
| `--maxArchived` | `MAX_ARCHIVED` | `50` | 归档保留场数，0 = 不限 |
| `--dataDir` | `DATA_DIR` | `./jiugong-data` | 持久化目录，`off` = 不持久化 |
| `--config` | `JIUQONG_CONFIG` | — | 配置文件路径（JSON） |

### 用法示例

```bash
# 直接指定
node --experimental-strip-types packages/server/src/main.ts \
  --port=8080 --maxSpectators=20 --dataDir=/var/lib/jiugong

# 用环境变量
PORT=8080 MAX_ARCHIVED=100 pnpm --filter @jiugong/server start

# 用配置文件
cat > jiugong.config.json <<'EOF'
{
  "port": 8080,
  "maxSpectators": 20,
  "maxArchived": 100,
  "dataDir": "/var/lib/jiugong"
}
EOF
node --experimental-strip-types packages/server/src/main.ts --config=jiugong.config.json
```

### 非法值会报错

配置写入后如果值不合法，服务器**拒绝启动**并给出原因：

```
配置错误：端口（--port）不是合法的非负整数：abc
```

不会静默使用默认值——否则你以为配了，实际没生效，是最难排查的问题。

---

## 局域网对战

手机和电脑连同一个 WiFi，让手机能访问到电脑的 IP。

```bash
# 1. 查本机局域网 IP
ipconfig          # Windows
ifconfig          # macOS / Linux

# 2. 起服务器，绑定所有网卡
node --experimental-strip-types packages/server/src/main.ts --port=5181

# 3. 前端也要能被局域网访问
pnpm --filter @jiugong/web dev --host 0.0.0.0
```

手机浏览器打开 `http://<你的局域网IP>:5180`，在「服务器」输入框填
`ws://<你的局域网IP>:5181`，房间号两人填一样即可。

### 防火墙

Windows 首次运行会弹窗询问是否允许 Node 访问网络 —— 勾选「专用网络」。
如果没弹或点了拒绝：

```powershell
New-NetFirewallRule -DisplayName "JiuGong Server" -Direction Inbound `
  -LocalPort 5181,5180 -Protocol TCP -Action Allow
```

---

## 长期运行

### systemd（Linux）

```ini
# /etc/systemd/system/jiugong.service
[Unit]
Description=JiuGong Plus Server
After=network.target

[Service]
Type=simple
User=jiugong
WorkingDirectory=/opt/jiugong
ExecStart=/usr/bin/node --experimental-strip-types packages/server/src/main.ts
Environment=PORT=5181
Environment=DATA_DIR=/var/lib/jiugong
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now jiugong
sudo journalctl -u jiugong -f
```

### 数据目录

```
/var/lib/jiugong/
  rooms/      进行中的房间（启动时恢复）
  archive/    已结束的对局（受 maxArchived 限制）
```

**备份只需拷这个目录。** 全部是对局的动作流，纯 JSON。

### 注意：服务器是内存态的

进程重启后：
- `rooms/` 里的对局会**恢复**（用动作流重算）
- `archive/` 里的归档**不恢复**到内存（它们是历史，通过 HTTP 查看）

观战者与在线状态不落盘——那些是连接态，重连即可。

---

## 前端构建

```bash
pnpm --filter @jiugong/web build
# 产物在 apps/web/dist/
```

产物是纯静态文件，可以用任何静态服务器托管（nginx / Caddy / GitHub Pages）。

### nginx 示例

```nginx
server {
    listen 80;
    server_name jiugong.example.com;

    root /var/www/jiugong;
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

前端通过界面上的「服务器」输入框连接 WebSocket，不需要额外配置。
如果 WebSocket 与服务端 HTTP 不同源，记得给 `/archive` 接口配 CORS
（服务端已默认返回 `access-control-allow-origin: *`）。

---

## 运行测试

```bash
# 全部单元/集成测试
pnpm -r test

# 浏览器验收（首次需要 npx playwright install chromium）
pnpm --filter @jiugong/web test:e2e

# 端到端冒烟（起真实服务器，走完整对战）
pnpm smoke

# 一次跑完
pnpm test:all
```

### 各部分测试数量

| 包 | 数量 | 内容 |
|---|---|---|
| `rules-core` 场景 | 89 | 逐条对齐 R 编号 |
| `rules-core` 变异 | 27 | 证明测试能抓 bug |
| 跨语言差分 | 13 | TS vs Python 独立实现互验 |
| `ai` | 34 | AI 决策场景 |
| `protocol` | 19 | 编解码 + 复算校验 + 观战消息 |
| `server` | 185 | 房间/观战/持久化/归档/查询/配置 |
| `web` 单元 | 10 | 纯展示函数 |
| `web` e2e | 158 | 真浏览器行为 + 几何 + 排版 + 移动端 |
| 冒烟 | 22 项 | 真实服务器 + 完整对战 |

---

## 健康检查

```bash
curl http://127.0.0.1:5181/health
```

```json
{
  "ok": true,
  "rooms": 3,
  "clients": 5,
  "persistent": true,
  "maxSpectators": 10,
  "maxArchived": 50
}
```

适合接入监控（探活只需看 `ok`）。

---

## 归档接口

```bash
# 列表（默认 20 条，最多 200）
curl 'http://127.0.0.1:5181/archive?limit=20&offset=0'

# 筛选
curl 'http://127.0.0.1:5181/archive?player=小明&result=win'

# 单场完整存档（可直接喂给前端导入）
curl 'http://127.0.0.1:5181/archive/<roomId>'

# 删除（只允许已结束的对局）
curl -X DELETE 'http://127.0.0.1:5181/archive/<roomId>'
```

**当前没有鉴权**——归档是公开战绩。如果要限制访问，
在反向代理层加 Basic Auth 或令牌校验。

---

## 常见问题

### 连不上服务器

1. 确认服务器在跑：`curl http://<IP>:5181/health`
2. 确认防火墙放行
3. 确认前端填的地址是 `ws://` 而不是 `http://`

### 「房间已满」

一个房间只有两个座位。第三人请勾选「观战」。

### 观战人数已满

默认上限 10 人。需要更多请用 `--maxSpectators` 调高（0 = 不限）。

### 重启后对局消失

- 如果 `dataDir` 是 `off`，本来就不持久化
- 如果对局**已经结束**，它进了 `archive/`，不会恢复到进行中列表
- 检查 `dataDir` 目录是否有写权限
