# ops 目錄說明

此目錄集中部署與運維相關配置，減少根目錄雜訊。

## 文件用途

- `Dockerfile`：應用映像建置（前端 + 後端編譯）
- `Dockerfile.nginx`：Nginx 靜態站點映像建置
- `nginx.conf`：反向代理、路由、限流與安全標頭配置
- `ecosystem.config.js`：PM2 多進程啟動配置
- `postgresql.conf.tuning`：PostgreSQL 生產調優建議

## 常用命令

```bash
# 以 docker compose 啟動
docker compose -f ops/docker-compose.yml up -d --build

# PM2 啟動（已改為使用 ops 目錄下配置）
npm run pm2:start
```
