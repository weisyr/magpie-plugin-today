import assert from "node:assert/strict"
import { test } from "node:test"

import { avatarArtifactsOfConfig, isAvatarExportCommand, parseAvatarExportCommand } from "../src/avatars.mjs"
import { chatFetch, resetChatState } from "../src/chat.mjs"
import { SITES } from "../src/sites.mjs"
import { startMockToday } from "./mock-today.mjs"

test("触发指令识别", () => {
  assert.equal(isAvatarExportCommand("导出形象资源"), true)
  assert.equal(isAvatarExportCommand("导出形象资源。"), true)
  assert.equal(isAvatarExportCommand("导出 Today 形象动画"), true)
  assert.equal(isAvatarExportCommand("帮我导出形象资源"), false)
  assert.equal(isAvatarExportCommand("画只猫"), false)
  assert.deepEqual(parseAvatarExportCommand("导出形象资源"), { name: "" })
  assert.deepEqual(parseAvatarExportCommand("导出形象资源 黑帅"), { name: "黑帅" })
})

const config = {
  data: {
    defaultAvatarStatesGroups: [
      {
        id: "black-cat",
        name: "黑帅",
        states: {
          idle: { url: "/v1/files/cat_idle.mp4", mimeType: "video/mp4" },
          thinking: { videoUrl: "/v1/files/cat_thinking.mp4", posterUrl: "/v1/files/cat_thinking.png" },
          happy: "/v1/files/cat_happy.webp",
        },
      },
      {
        name: "黄鸭",
        avatarStates: [
          { state: "idle", url: "/v1/files/duck_idle.mp4" },
          { state: "idle", url: "/v1/files/duck_idle.mp4" },
        ],
      },
    ],
  },
}

test("优先提取 defaultAvatarStatesGroups 顶部形象并去重，不混入 defaultAvatars 剪影", () => {
  const withSilhouettes = { data: { ...config.data, defaultAvatars: [{ name: "剪影", url: "/v1/files/silhouette.png" }] } }
  const artifacts = avatarArtifactsOfConfig(withSilhouettes, "https://api.todayai.cn/")
  assert.equal(artifacts.length, 5)
  assert.match(artifacts[0].source, /顶部形象/)
  assert.ok(!artifacts.some((a) => a.url.includes("silhouette")))
})

test("顶部形象字段为空时 defaultAvatars 兜底并标注", () => {
  const artifacts = avatarArtifactsOfConfig(
    { data: { characters: [{ value: "cat" }], defaultAvatars: [{ name: "剪影", url: "/v1/files/silhouette.png" }] } },
    "https://api.todayai.cn/",
  )
  assert.equal(artifacts.length, 1)
  assert.match(artifacts[0].source, /兜底/)
})

test("提取全部形象状态资源并去重", () => {
  const artifacts = avatarArtifactsOfConfig(config, "https://api.todayai.cn/")
  assert.deepEqual(
    artifacts.map((a) => a.filename),
    ["idle.mp4", "thinking.mp4", "thinking-封面.png", "happy.webp", "idle.mp4"],
  )
  assert.equal(artifacts[0].url, "https://api.todayai.cn/v1/files/cat_idle.mp4")
  assert.equal(artifacts[2].isImage, true)
  assert.equal(artifacts[0].type, "video")
  assert.deepEqual(avatarArtifactsOfConfig({ data: {} }, "https://api.todayai.cn/"), [])
})

async function sendCommand(mock, stream, site = SITES.cn, text = "导出形象资源") {
  return chatFetch({
    site,
    overrides: mock.overrides,
    input: new Request("http://local/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "today", stream, messages: [{ role: "user", content: text }] }),
    }),
    token: "mock-token",
    deviceId: "web_avatars",
    accountKey: `acct-avatars-${stream}-${site.key}`,
    toolSyncDelayMs: 0,
  })
}

test("mock 导出形象资源：无参数只列清单，按形象分批只回 zip 不逐个内嵌", async () => {
  resetChatState()
  const mock = await startMockToday({ siteKey: "cn", appConfig: config })
  try {
    // 无参数：只列形象清单，不下载不打包
    const listWhole = await (await sendCommand(mock, false)).json()
    const listText = JSON.stringify(listWhole.choices[0].message.content)
    assert.match(listText, /1\. 黑帅（4 个）/)
    assert.match(listText, /导出形象资源 序号/)
    assert.doesNotMatch(listText, /data:application\/zip/)
    assert.equal(mock.state.downloads.length, 0)
    // 按形象：只打黑帅，只回清单+单个 zip，不逐个内嵌
    const whole = await (await sendCommand(mock, false, SITES.cn, "导出形象资源 1")).json()
    const content = whole.choices[0].message.content
    assert.ok(Array.isArray(content), "非流式应给 text + file content 双份")
    const text = content.find((c) => c.type === "text").text
    const filePart = content.find((c) => c.type === "file")
    assert.equal(filePart.file.filename, "today-avatars-黑帅.zip")
    assert.match(text, /形象「黑帅」共 4 个资源，下载成功 4 个/)
    assert.match(text, /\[📎 today-avatars-黑帅\.zip\]\(<data:application\/zip;base64,/)
    assert.doesNotMatch(text, /data:video\//)
    assert.doesNotMatch(text, /data:image\//)
    assert.doesNotMatch(text, /https:\/\/artifacts/)
    // zip 可解压：EOCD 条目数 + 中央目录文件名 + CRC 校验
    const zip = Buffer.from(filePart.file.file_data.split(",", 2)[1], "base64")
    assert.equal(zip.readUInt32LE(0), 0x04034b50)
    const eocd = zip.length - 22
    assert.equal(zip.readUInt32LE(eocd), 0x06054b50)
    assert.equal(zip.readUInt16LE(eocd + 10), 4)
    const names = [...zip.toString("latin1").matchAll(/[^\x00-\x1f]{2,}\/(?:idle|thinking|happy)[^\x00-\x1f]*?\.(?:mp4|png|webp)/g)].map((m) => m[0])
    assert.ok(names.length >= 4, `zip 内文件名应可读: ${names}`)
    assert.ok(mock.state.configRequests >= 1)
    assert.ok(mock.state.downloads.every((d) => d.auth))
    // 不应把指令发给 Today 对话
    assert.equal(mock.state.appended.length, 0)

    const streamed = await (await sendCommand(mock, true)).text()
    assert.match(streamed, /导出形象资源 序号/)
    assert.match(streamed, /\[DONE\]/)
  } finally {
    await mock.close()
  }
})

test("mock 国际站导出形象资源走 api.today.ai 同构端点", async () => {
  resetChatState()
  const mock = await startMockToday({ siteKey: "global", appConfig: config })
  try {
    const whole = await (await sendCommand(mock, false, SITES.global)).json()
    assert.match(JSON.stringify(whole.choices[0].message.content), /1\. 黑帅（4 个）/)
    assert.ok(mock.state.configRequests >= 1)
  } finally {
    await mock.close()
  }
})

test("1 组含 6 个 options（uuid 名）正确拆成 6 个形象，序号导出", async () => {
  const uuid = (i) => `0ef7ed4e-bb0b-4b22-8494-5d95528e530${i}`
  const six = { data: { defaultAvatarStatesGroups: [{ id: uuid(0), options: Array.from({ length: 6 }, (_, i) => ({
    id: uuid(i + 1),
    states: { idle: { url: `/v1/files/a${i}_idle.mp4` }, replying: { url: `/v1/files/a${i}_replying.mp4` } },
  })) }] } }
  const artifacts = avatarArtifactsOfConfig(six, "https://api.todayai.cn/")
  assert.equal(artifacts.length, 12)
  assert.deepEqual([...new Set(artifacts.map((a) => a.avatar))], ["形象1", "形象2", "形象3", "形象4", "形象5", "形象6"])
  assert.deepEqual([...new Set(artifacts.map((a) => a.avatarIndex))], [1, 2, 3, 4, 5, 6])
  resetChatState()
  const mock = await startMockToday({ siteKey: "cn", appConfig: six })
  try {
    const list = await (await sendCommand(mock, false)).json()
    const listText = JSON.stringify(list.choices[0].message.content)
    assert.match(listText, /共 6 个形象、12 个资源/)
    assert.doesNotMatch(listText, /0ef7ed4e/)
    const whole = await (await sendCommand(mock, false, SITES.cn, "导出形象资源 2")).json()
    const content = whole.choices[0].message.content
    const text = content.find((c) => c.type === "text").text
    assert.match(text, /形象「形象2」共 2 个资源，下载成功 2 个/)
    assert.equal(content.find((c) => c.type === "file").file.filename, "today-avatars-形象2.zip")
  } finally { await mock.close() }
})
