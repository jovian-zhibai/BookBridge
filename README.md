# BookBridge

> 把书签同步到你自己的 GitHub 私有 Gist，多台电脑自动合并，只增不删、永不重复。

原来是 EasyB，v1.5 起改名 BookBridge。云端文件名仍是 `easyb.json`，老数据继续可用。

## 它解决什么问题

Chrome 自带同步要登录同一个 Google 账号，国内不好用；第三方同步服务要你把全部书签交出去。
BookBridge 换的是归属：**书签放在你自己 GitHub 账号下的私有 Gist**，不经过任何书签同步服务商。

说清代价：**GitHub 本身也是第三方平台**，它保管这份私有 Gist，能读到明文书签。
换来的是没有中间商、没有订阅、数据归属明确。要连 GitHub 都不经过，只能自己搭服务（那就不是扩展了）。

## 安装（三步）

1. 下载解压 <https://github.com/jovian-zhibai/BookBridge/archive/refs/heads/main.zip>
2. 打开 `chrome://extensions/`，右上角开启「开发者模式」
3. 点「加载已解压的扩展程序」，选到有 `manifest.json` 的那一层

Edge / Brave 同理，地址换成 `edge://extensions/`、`brave://extensions/`。

## 用法

1. **设置** 面板填 GitHub Personal Access Token（只要 `gist` 权限）；Gist ID 留空会自动建一个私有 Gist
2. 第一台机器点「上传书签」，把本机书签推到云端
3. 之后不用管：**本机书签改动 2 分钟后自动上传，每 5 分钟自动拉一次云端**
4. 第二台机器填同样的 token（Gist ID 会自动找到），然后它就会自己跟上

设置面板有「立即同步」和「自动同步」开关，并显示上一次同步的结果（新增几条、清理几条重复）。

## 同步为什么不会翻倍

```
判定"同一个书签"：只看归一化 URL
  —— 去掉 #hash、末尾斜杠、utm_* / ref / spm 这类跟踪参数
  —— 不看标题（你会改），不看 ID（每台机器都不同）

合并：本地 ∪ 云端，按 URL 去重，本地重复保留书签栏里第一个
文件夹：按标题路径逐级匹配，找不到才新建（不会每次多建一层同名目录）
回传：只有条数变了才写回 Gist
```

旧版本（1.3 及以前）是"清空本地再重建"，根节点 ID 对不上就会把整棵树当新的建一遍，
于是 200 条书签同步完变成 400 条。1.4 起改成按 URL 求并集，历史重复会在首次启动时自动清掉。

**刻意不做双向删除**：A 电脑删掉的书签，不会在 B 电脑被删。双向删除要记墓碑，复杂一个量级，个人书签场景不划算。

## 获取 GitHub Token

1. 登录 GitHub → 右上角头像 → **Settings**
2. 左侧拉到底 → **Developer settings** → **Personal access tokens** → **Tokens (classic)**
3. **Generate new token (classic)**，Note 随便写（如 `BookBridge`），有效期按需
4. 权限只勾 **gist**，生成后立刻复制（只显示一次）
5. 粘贴到扩展的 **GitHub Token** 字段

## 隐私

- Token 和 Gist ID 存在 `chrome.storage.local`，只有本扩展能读
- 书签只发往 `api.github.com` 的目标是你自己的私有 Gist
- 没有统计、没有埋点、没有远端配置

## 已知限制

- 只测过 Chromium 系（Chrome / Edge / Brave）
- 两台机器都已装过时，建议一台点一次「上传」，另一台点一次「下载」，让基线对齐

## License

[MIT](LICENSE)
