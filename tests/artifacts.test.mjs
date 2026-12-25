import assert from "node:assert/strict"
import { test } from "node:test"

import { chatFetch, resetChatState } from "../src/chat.mjs"
import { artifactsMarkdown, artifactsOfMessage } from "../src/pure.mjs"
import { SITES } from "../src/sites.mjs"
import { startMockToday } from "./mock-today.mjs"

const replyParts = [
  {
    messageType: "image",
    content: {
      uploadedFile: {
        id: "img_1",
        url: "/v1/files/img_1/download",
        downloadUrl: "/v1/files/img_1/download",
        filename: "cat.png",
        mimeType: "image/png",
        type: "image",
        fileRef: { fileId: "nd_img", versionId: "v1" },
      },
    },
  },
  {
    messageType: "card",
    content: {
      artifact: {
        filename: "报告.pdf",
        mimeType: "application/pdf",
        downloadUrl: "/v1/files/report_pdf/download",
      },
    },
  },
  {
    messageType: "attachment",
    content: {
      attachment: {
        filename: "数据表.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        url: "/v1/files/data_xlsx/download",
      },
    },
  },
  {
    type: "video",
    media: { filename: "演示.mp4", mimeType: "video/mp4", url: "/v1/files/demo_mp4/download" },
  },
  {
    type: "audio",
    file: { filename: "语音.mp3", mimeType: "audio/mpeg", url: "/v1/files/voice_mp3/download" },
  },
  {
    type: "file",
    uploadedFile: {
      filename: "打包.zip",
      mimeType: "application/zip",
      downloadUrl: "/v1/files/bundle_zip/download",
    },
  },
  {
    messageType: "image",
    content: { filename: "inline.webp", mimeType: "image/webp", b64_json: "UklGRg==" },
  },
  // 重复快照/重复字段不应重复回传；普通网页链接不是文件产物。
  {
    messageType: "image",
    content: { uploadedFile: { filename: "cat.png", mimeType: "image/png", url: "/v1/files/img_1/download" } },
  },
  { messageType: "card", content: { url: "https://example.com/page" } },
]

test("提取 Today 全部文件产物：图片/文档/表格/视频/音频/压缩包/base64", () => {
  const artifacts = artifactsOfMessage({ body: { parts: replyParts } }, "https://api.todayai.cn")
  assert.deepEqual(
    artifacts.map((a) => a.filename),
    ["cat.png", "报告.pdf", "数据表.xlsx", "演示.mp4", "语音.mp3", "打包.zip", "inline.webp"],
  )
  const markdown = artifactsMarkdown(artifacts)
  assert.match(markdown, /!\[cat\.png\]\(<https:\/\/api\.todayai\.cn\/v1\/files\/img_1\/download>\)/)
  assert.match(markdown, /\[📎 报告\.pdf\]\(<https:\/\/api\.todayai\.cn\/v1\/files\/report_pdf\/download>\)/)
  assert.match(markdown, /\[📎 数据表\.xlsx\]/)
  assert.match(markdown, /\[📎 演示\.mp4\]/)
  assert.match(markdown, /\[📎 语音\.mp3\]/)
  assert.match(markdown, /\[📎 打包\.zip\]/)
  assert.match(markdown, /!\[inline\.webp\]\(<data:image\/webp;base64,UklGRg==>\)/)
})

async function send(mock, stream, accountKey) {
  return chatFetch({
    site: SITES.cn,
    overrides: mock.overrides,
    input: new Request("http://local/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "today",
        stream,
        messages: [{ role: "user", content: "生成图片和文件" }],
      }),
    }),
    token: "jwt-artifacts",
    deviceId: "web_artifacts",
    accountKey,
    toolSyncDelayMs: 0,
  })
}

test("mock Today 产物回传：非流式与流式均包含全部文件且不重复", async () => {
  resetChatState()
  const mock = await startMockToday({
    siteKey: "cn",
    withWebSocket: true,
    replyText: ["已生成", "，请查收"],
    replyParts,
  })
  try {
    const whole = await (await send(mock, false, "acct-artifacts-whole")).json()
    const wholeText = whole.choices[0].message.content
    assert.match(wholeText, /已生成，请查收/)
    for (const name of ["cat.png", "报告.pdf", "数据表.xlsx", "演示.mp4", "语音.mp3", "打包.zip", "inline.webp"]) {
      assert.equal(wholeText.split(`[${name}]`).length + wholeText.split(`[📎 ${name}]`).length - 2, 1, `${name} 应只出现一次`)
    }

    const streamed = await (await send(mock, true, "acct-artifacts-stream")).text()
    const pieces = streamed
      .split("\n")
      .filter((line) => line.startsWith("data: ") && !line.includes("[DONE]"))
      .map((line) => JSON.parse(line.slice(6))?.choices?.[0]?.delta?.content ?? "")
      .join("")
    assert.match(pieces, /已生成，请查收/)
    assert.match(pieces, /!\[cat\.png\]\(<data:image\/png;base64,/)
    assert.match(pieces, /\[📎 报告\.pdf\]/)
    assert.match(pieces, /\[📎 打包\.zip\]/)
    assert.equal(pieces.split("![cat.png]").length - 1, 1)
  } finally {
    await mock.close()
  }
})

test("mock Today 轮询兜底同样回传文件产物", async () => {
  resetChatState()
  const mock = await startMockToday({
    siteKey: "cn",
    withWebSocket: false,
    replyText: ["轮询完成"],
    replyParts,
  })
  try {
    const whole = await (await send(mock, false, "acct-artifacts-poll")).json()
    assert.match(whole.choices[0].message.content, /!\[cat\.png\]\(<data:image\/png;base64,/)
    assert.match(whole.choices[0].message.content, /\[📎 数据表\.xlsx\]/)
  } finally {
    await mock.close()
  }
})

test("相对路径/协议相对/path 字段的产物按站点基址补全，不静默丢弃", () => {
  const artifacts = artifactsOfMessage({ body: { parts: [
    { messageType: "image", content: { uploadedFile: { filename: "a.png", mimeType: "image/png", url: "/v1/files/f1/download" } } },
    { type: "file", file: { filename: "b.pdf", mimeType: "application/pdf", path: "files/f2/b.pdf" } },
    { type: "file", file: { filename: "c.zip", mimeType: "application/zip", downloadUrl: "//cdn.todayai.cn/c.zip" } },
  ] } }, "https://api.todayai.cn")
  assert.deepEqual(artifacts.map((a) => a.url), [
    "https://api.todayai.cn/v1/files/f1/download",
    "https://api.todayai.cn/files/f2/b.pdf",
    "https://cdn.todayai.cn/c.zip",
  ])
})

test("ver_ 内部 id 不当文件名，产物带 fileRef 供下载拼端点", () => {
  const [a] = artifactsOfMessage({ body: { parts: [
    { messageType: "image", content: { uploadedFile: {
      filename: "ver_f55c82539d6c0c2466680d34467", mimeType: "image/png",
      path: "ver_f55c82539d6c0c2466680d34467",
      fileRef: { fileId: "nd_cat", versionId: "ver_f55c82539d6c0c2466680d34467" },
    } } },
  ] } }, "https://api.todayai.cn")
  assert.equal(a.filename, "生成的图片.png")
  assert.equal(a.fileId, "nd_cat")
  assert.equal(a.versionId, "ver_f55c82539d6c0c2466680d34467")
})

test("纯对话模式只带最后一条用户原文", async () => {
  const { promptFromMessages } = await import("../src/pure.mjs")
  const messages = [
    { role: "system", content: "DSH 系统提示 ".repeat(100) },
    { role: "user", content: "旧问题" },
    { role: "assistant", content: "旧回答" },
    { role: "tool", content: "工具结果", tool_call_id: "t1" },
    { role: "user", content: "画只猫" },
  ]
  assert.equal(promptFromMessages(messages, { pureChat: true, includeSystem: true }), "画只猫")
})

test("非图片文件下载转 data URL：文档/表格/演示/视频/音频/压缩包/PDF/JSON/HTML，及链接回退", async () => {
  const { downloadArtifact } = await import("../src/http.mjs")
  const cases = [
    ["报告.pdf", "application/pdf", Buffer.from("%PDF-1.4 x")],
    ["文档.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", Buffer.from([0x50,0x4b,3,4,1])],
    ["数据.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", Buffer.from([0x50,0x4b,3,4,2])],
    ["演示.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", Buffer.from([0x50,0x4b,3,4,3])],
    ["视频.mp4", "video/mp4", Buffer.concat([Buffer.from([0,0,0,24]), Buffer.from("ftypisom")])],
    ["语音.mp3", "audio/mpeg", Buffer.from("ID3xxxx")],
    ["打包.zip", "application/zip", Buffer.from([0x50,0x4b,3,4,9])],
    ["数据.json", "application/json", Buffer.from('{"a":1}')],
    ["页面.html", "text/html", Buffer.from("<html>hi</html>")],
    ["表格.csv", "text/csv", Buffer.from("a,b\n1,2")],
  ]
  for (const [filename, mimeType, body] of cases) {
    const got = await downloadArtifact({
      site: SITES.cn, token: "t", deviceId: "d",
      artifact: { filename, mimeType, isImage: false, url: "https://api.todayai.cn/v1/files/x/download" },
      fetchImpl: async () => new Response(body, { headers: { "content-type": mimeType } }),
    })
    assert.ok(got?.url.startsWith(`data:${mimeType};base64,`), `${filename} 应内嵌为 data URL`)
    assert.equal(Buffer.from(got.url.split(",")[1], "base64").equals(body), true)
  }
  // octet-stream + 无声明类型：按文件头嗅探并补扩展名，能打开
  const sniffed = await downloadArtifact({
    site: SITES.cn, token: "t", deviceId: "d",
    artifact: { filename: "下载文件", mimeType: "", isImage: false, url: "https://api.todayai.cn/v1/files/y/download" },
    fetchImpl: async () => new Response(Buffer.from("%PDF-1.7 y"), { headers: { "content-type": "application/octet-stream", "content-disposition": "attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.pdf" } }),
  })
  assert.equal(sniffed.mimeType, "application/pdf")
  assert.equal(sniffed.filename, "报告.pdf")
  // 下载失败/错误页：返回 null，上层保留原链接回退，不静默丢
  const failed = await downloadArtifact({
    site: SITES.cn, token: "t", deviceId: "d",
    artifact: { filename: "报告.pdf", mimeType: "application/pdf", isImage: false, url: "https://api.todayai.cn/v1/files/z/download" },
    fetchImpl: async () => new Response("<html>login</html>", { headers: { "content-type": "text/html" } }),
  })
  assert.equal(failed, null)
})

test("纯对话剥掉 system-reminder 技能目录注入，只留原话", async () => {
  const { promptFromMessages, stripInjectedText, lastUserContent, attachmentsOf } = await import("../src/pure.mjs")
  const injection = `<system-reminder>
The available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:
<available_skills>
- \`apk-reverse\`: 手机端 Android APK 逆向作业规范
- \`companion-adapt\`: Live2D 模型适配
</available_skills>
</system-reminder>`
  // 注入拼在原话后面
  assert.equal(promptFromMessages([
    { role: "system", content: "DSH 系统提示" },
    { role: "user", content: `生成一只黑狗\n${injection}` },
  ], { pureChat: true }), "生成一只黑狗")
  // 注入拼在原话前面
  assert.equal(promptFromMessages([
    { role: "user", content: `${injection}\n导出形象资源` },
  ], { pureChat: true }), "导出形象资源")
  // 最后一条只有注入（截图场景）→ 往前找真正原话，附件保留
  const messages = [
    { role: "user", content: [
      { type: "text", text: "看这张图" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
    ] },
    { role: "assistant", content: "好的" },
    { role: "user", content: injection },
  ]
  assert.equal(promptFromMessages(messages, { pureChat: true }), "看这张图")
  assert.equal(attachmentsOf(lastUserContent(messages)).length, 1)
  // 未闭合注入块
  assert.equal(stripInjectedText("画只猫\n<system-reminder>技能目录没闭合"), "画只猫")
  assert.equal(stripInjectedText("<available_skills>- a\n- b"), "")
  // 普通尖括号文本不误删
  assert.equal(stripInjectedText("a < b 且 c > d"), "a < b 且 c > d")
})

test("v0.4.9 artifacts 域名+storagePath 直下、元数据二跳、share-links、诊断状态码", async () => {
  const { downloadArtifactWithDiagnostics, artifactDownloadCandidates, formatDownloadAttempts } = await import("../src/http.mjs")
  const png = Buffer.from([0x89,0x50,0x4e,0x47,1,2])
  const art = { filename: "black-dog.png", mimeType: "image/png", isImage: true,
    url: "https://api.todayai.cn/ver_47b736", storagePath: "users/u1/black-dog.png", fileId: "file_1", versionId: "ver_47b736" }
  const cands = artifactDownloadCandidates(art, SITES.cn)
  assert.equal(cands[0], "https://artifacts.todayai.cn/users/u1/black-dog.png")
  assert.ok(cands.includes("https://artifacts.todayai.cn/ver_47b736"))
  // artifacts 直下成功且带鉴权
  let auth = ""
  const ok = await downloadArtifactWithDiagnostics({ site: SITES.cn, token: "tok", deviceId: "d", artifact: art,
    fetchImpl: async (url, opts) => { auth = opts.headers.authorization; return new Response(png, { headers: { "content-type": "image/png" } }) } })
  assert.ok(ok.artifact.url.startsWith("data:image/png;base64,"))
  assert.equal(auth, "Bearer tok")
  // 全失败：诊断含每个候选状态码，不含 token
  const fail = await downloadArtifactWithDiagnostics({ site: SITES.cn, token: "tok", deviceId: "d", artifact: art,
    fetchImpl: async () => new Response("no", { status: 403 }) })
  assert.equal(fail.artifact, null)
  assert.ok(fail.attempts.length >= 4 && fail.attempts.every((a) => a.status === 403))
  assert.ok(!formatDownloadAttempts(fail.attempts).includes("tok"))
  assert.ok(!formatDownloadAttempts(fail.attempts).includes("artifacts.todayai.cn"), "诊断只回状态码不刷 URL")
  // 元数据二跳：候选全 404，GET /v1/files/file_1 返回 storagePath 再下
  const meta = await downloadArtifactWithDiagnostics({ site: SITES.cn, token: "t", deviceId: "d",
    artifact: { ...art, storagePath: "", path: "" },
    fetchImpl: async (url) => {
      if (url === "https://api.todayai.cn/v1/files/file_1")
        return Response.json({ data: { file: { storagePath: "users/u1/black-dog.png" } } })
      if (url === "https://artifacts.todayai.cn/users/u1/black-dog.png")
        return new Response(png, { headers: { "content-type": "image/png" } })
      return new Response("no", { status: 404 })
    } })
  assert.ok(meta.artifact?.url.startsWith("data:image/png"))
  // share-links 兜底
  const share = await downloadArtifactWithDiagnostics({ site: SITES.cn, token: "t", deviceId: "d", artifact: art,
    fetchImpl: async (url, opts) => {
      if (url.endsWith("/v1/files/share-links")) {
        assert.equal(JSON.parse(opts.body).path, "users/u1/black-dog.png")
        return Response.json({ data: { shareLink: "https://artifacts.todayai.cn/shared/abc.png" } })
      }
      if (url === "https://artifacts.todayai.cn/shared/abc.png")
        return new Response(png, { headers: { "content-type": "image/png" } })
      return new Response("no", { status: 401 })
    } })
  assert.ok(share.artifact?.url.startsWith("data:image/png"))
})

test("directArtifactUrl：视频优先 artifacts 直链，uuid 文件名缩短", async () => {
  const { directArtifactUrl } = await import("../src/http.mjs")
  const { artifactMarkdown } = await import("../src/pure.mjs")
  const artifact = {
    url: "https://api.todayai.cn/v1/files/ver_abc/download",
    storagePath: "users/u1/0ef7ed4e-bb0b-4b22-8494-5d95528e5302-idle.mp4",
    filename: "0ef7ed4e-bb0b-4b22-8494-5d95528e5302-idle.mp4",
    mimeType: "video/mp4", type: "video", isImage: false,
  }
  assert.equal(
    directArtifactUrl(artifact, SITES.cn),
    "https://artifacts.todayai.cn/users/u1/0ef7ed4e-bb0b-4b22-8494-5d95528e5302-idle.mp4",
  )
  assert.match(artifactMarkdown({ ...artifact, url: directArtifactUrl(artifact, SITES.cn) }), /^\[📎 视频\.mp4\]\(<https:\/\/artifacts\.todayai\.cn\//)
})

test("v0.4.11 视频链接优先 share-links，失败回退直链并标注状态码", async () => {
  const { resolveArtifactLink } = await import("../src/http.mjs")
  const art = { filename: "idle.mp4", isImage: false, storagePath: "avatars/x/idle.mp4",
    url: "https://artifacts.todayai.cn/avatars/x/idle.mp4" }
  const ok = await resolveArtifactLink({ site: SITES.cn, token: "t", deviceId: "d", artifact: art,
    fetchImpl: async (url, init) => {
      assert.match(String(url), /\/v1\/files\/share-links$/)
      assert.deepEqual(JSON.parse(init.body), { path: "avatars/x/idle.mp4" })
      return new Response(JSON.stringify({ data: { shareLink: "https://todayai.cn/s/abc" } }),
        { status: 200, headers: { "content-type": "application/json" } })
    } })
  assert.equal(ok.url, "https://todayai.cn/s/abc")
  assert.equal(ok.source, "share-links")
  const fail = await resolveArtifactLink({ site: SITES.cn, token: "t", deviceId: "d", artifact: art,
    fetchImpl: async () => new Response("no", { status: 404 }) })
  assert.match(fail.url, /^https:\/\/artifacts\.todayai\.cn\//)
  assert.equal(fail.source, "artifacts直链")
  assert.equal(fail.shareStatus, "404")
})
