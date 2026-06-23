# Zhou

夏以昼角色资料、语料和本地聊天网页。

## 目录

- `character_profile.md`：角色卡和对话规则。
- `dialogues.jsonl` / `world_lore.jsonl` / `world_storyline.jsonl` / `style_examples.jsonl`：检索语料。
- `Phoneandtext/`：短信和电话样本来源。
- `xia-chat-lab/`：微信页和家中互动页。

## 本地启动

```powershell
cd xia-chat-lab
npm start
```

启动后访问：

- 微信页：http://127.0.0.1:8787/index.html
- 互动页：http://127.0.0.1:8787/interaction.html

`xia-chat-lab/config.local.json` 用于本地模型 Key，不提交到 git。

## 云端部署

这个项目需要 Node 后端调用模型接口，不能只用 GitHub Pages 部署。推荐使用 Render：

1. 打开 Render，新建 Blueprint 或 Web Service。
2. 连接 GitHub 仓库 `Autumnsplash/Z`。
3. 使用仓库里的 `render.yaml` 部署。
4. 在 Render 环境变量里填写 `DEEPSEEK_API_KEY`。
5. 部署完成后访问 Render 分配的公开网址。
