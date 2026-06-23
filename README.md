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
