# LexiShelf — iPad 本地阅读与多语言词汇 PWA

这是一个独立实现的阅读型网页应用，交互参考 SentiaRead 的公开功能介绍，但不使用其品牌素材或内部代码。

## 当前包含

- EPUB 与 Word `.docx` 导入；旧版 `.doc` 不支持，需要先另存为 `.docx`。
- 本地书架、章节目录、阅读位置、字号与深浅主题记忆。
- 点选正文单词后显示释义卡片，不跳离原文；再次查阅后自动加入学习词本。
- 已加入学习的单词在当前及其他同语言书籍中高亮，并在词后显示简短释义。
- 多语言书籍语言自动估计，并允许在导入前通过设置指定默认语言；各语言分开收录词条。
- 段落摘录、高亮与笔记。
- 免费在线翻译（MyMemory）与英文免费词典（Free Dictionary API）；可选自定义 OpenAI-compatible API。
- 导入个人 JSON／TSV／CSV 词典、导出与恢复完整 JSON 备份。
- 可在阅读页调整单本书的识别语言，修正自动识别结果。
- PWA 离线应用外壳；导入后的书籍内容保存在当前浏览器 IndexedDB。

- 取消单词翻译/标记与取消高亮。
- 章节朗读与 Word Radio（系统语音；需保持屏幕亮着、应用在前台）。

## 在 iPad 上安装

1. 将整个文件夹部署到一个支持 HTTPS 的静态网站托管服务。不要直接从 `file://` 打开，也不要只把 `index.html` 发到 iPad；PWA 与离线缓存需要 HTTPS 网站来源。
2. 在 iPad Safari 打开部署后的网站，等待首次加载完成。
3. 点 Safari「分享」→「加入主画面」，之后从主画面图标启动。
4. 在应用内点「导入书籍」，从「文件」选择 `.epub` 或 `.docx`。
5. 定期在「词汇本」或「阅读设置」导出备份 JSON，并把备份存到 iCloud Drive／其他位置。

推荐将文件夹整体部署；不要删除 `app.js`、`styles.css`、`sw.js`、`manifest.webmanifest` 或 `icon.svg`。

## 重要技术边界

- 数据默认存放在本机浏览器 IndexedDB，不会自动同步到其他设备。清除 Safari 网站数据、卸载网页应用或浏览器清理站点资料可能造成数据丢失，请定期导出备份。
- EPUB/DOCX 解析依赖浏览器 `DecompressionStream('deflate-raw')`，应使用较新的 iPadOS Safari。DRM 加密 EPUB 不支持。
- DOCX 当前提取文字、基础格式与表格；复杂版式、批注、脚注、公式、浮动图片和特殊字体可能无法完全还原。
- 自动语言识别是本地启发式估计。拉丁字母语言（如意大利语、法语、西班牙语、拉丁语）文本太短时可能判断错误；可在阅读页调整单本书语言，或在设置里指定默认语言。
- 默认翻译优先使用 Google 翻译的非官方公共接口（无保证，可能失效），备用 MyMemory，英文词典来自 Free Dictionary API，均需要联网且受第三方服务可用性／限额约束。它们不是 AI 模型，也没有离线完整词库。
- 自定义 AI 接口仅支持 OpenAI-compatible Chat Completions 格式。它不使用 ChatGPT Plus／订阅额度；API Key 只保留在当前页面内存中，刷新后需重填。请求会发送至你填写的服务商。
- 网页不能直接调用 Apple 的系统 Translation 框架。Safari 的系统级翻译／查找能力需由用户在系统界面操作。
- 当前是单设备本地版本，没有账号系统、云端同步、FSRS 复习计划或 PDF 阅读。

## 个人词典格式

TSV 每行一条：

```text
abide\t遵守；忍受
reticent\t沉默寡言的；不轻易表露的
```

也可导入 JSON：

```json
[
  {"word":"abide","meaning":"遵守；忍受","lang":"en"},
  {"word":"casa","meaning":"房子","lang":"it"}
]
```

不带 `lang` 的词条会使用设置里的默认书籍语言（如果为自动则按英语处理）。

## 离线词典

支持 ECDICT 的 `ecdict.csv`（英汉）和 kaikki 的 `.jsonl`（如中文维基词典的意大利语数据）。词典单独保存，不进入词本，也不包含在备份里。

## 开发预览

使用任何静态 HTTP 服务器提供本目录即可，例如：

```bash
python3 -m http.server 8080
```

浏览器访问 `http://localhost:8080` 可以测试基本功能；正式 iPad 安装仍需 HTTPS 部署。
