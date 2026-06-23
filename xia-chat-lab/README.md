# 夏以昼聊天页

本目录是夏以昼微信页和家中互动页的本地网页版本。

## 启动

```powershell
npm start
```

默认地址：

- 微信页：http://127.0.0.1:8787/index.html
- 互动页：http://127.0.0.1:8787/interaction.html

同一局域网手机访问时，把 `127.0.0.1` 换成电脑 IPv4 地址。

## 本地配置

`config.local.json` 存放模型 Key，只保留在本地，不提交到 git。

## 部署说明

项目依赖 `/api/chat`、`/api/proactive` 等 Node 后端接口，不能直接部署成纯 GitHub Pages 静态站点。仓库根目录提供了 `render.yaml`，可以用 Render 从 GitHub 部署。

Render 部署时需要设置：

- `DEEPSEEK_API_KEY`
- `MODEL_PROVIDER=deepseek`
