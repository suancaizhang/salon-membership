# 青禾 — 获客介绍视频

成片：**qinghe-intro.mp4**（1920×1080 @30fps，H.264 + AAC，117.6 秒，约 24.5 MB）

## 分镜

见 [video-script.md](video-script.md)。叙事结构：痛点（S01–S04）→ 品牌亮相（S05）→
功能演示：储值批次 / 500+100 / 按批次扣减 / 顾客自查 / 次卡核销 / 退款规则与凭据 / 日结（S06–S15）→
信任收束（S16–S17）→ 价格与 CTA（S18–S19）。

## 重新生成

```powershell
# 1. 渲染 19 帧（用项目自带 Playwright Chromium）
node render-frames.cjs

# 2. 生成旁白（Windows SAPI · Microsoft Huihui zh-CN，Rate=-2）
$env:FFMPEG='D:\workspace\理发店会员体系\.local\ffmpeg-dl\ffmpeg-9.0.2-essentials_build\bin\ffmpeg.exe'
python -I gen-audio.py

# 3. 合成（每场景 Ken Burns → xfade 0.6s 链 → 旁白按场景起点对齐）
node build-video.cjs
```

依赖：项目内 `playwright`（chromium-1254 已装）、Windows 自带 Huihui 语音、
`.local/ffmpeg-dl/ffmpeg-9.0.2-essentials_build`（gyan.dev essentials 版，含 xfade/zoompan/drawtext）。

## 修改指南

- 改文案：同时改 `scenes.html` 对应场景 + `gen-audio.py` 的 LINES + `video-script.md`。
- 改节奏：`build-video.cjs` 顶部 `XF`（转场时长）、`TAIL`（片尾静置）、时长公式 `max(4.0, dur+1.3)`。
- 换品牌色：`scenes.html` 的 `:root` tokens（--brand 系列）。
- 二维码：S19 的 `.qr-box` 目前是占位棋盘格，投放前替换为真实微信/企业微信二维码
  （可用 `qrcode` 包生成后贴图，或改为「微信号文字」卡）。

## 诚实性备注（发布前必读）

1. 全部界面为**示意样式**，数据为虚构样例（张记理发、李先生等），每页页脚已标注
   「示意界面 · 以实际产品为准」；不代表系统截图。
2. 视频只展示已交付能力（储值/次卡/退款/日结，T01–T14）。
3. **S18「顾客收款直达门店」**描述的是商业模式（平台不抽佣、资金不落平台）；
   微信/支付宝渠道自动收款尚未接入（T15–T21）。对外投放前请确认这句话的口径，
   或改为「不抽流水，钱进自己口袋」等纯模式表述。
4. 「首店试点名额开放中」为营销话术，请按实际招募情况取舍。
5. 配音为机器音（Huihui），适合草案与内测转发；正式投放建议真人配音或付费 TTS 重做。
6. 当前 699 元为试点报价（产品基线 §11），若调价需同步 S18 与旁白。
