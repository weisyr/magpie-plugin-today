// Muse 1.0 交付层移植测试（v0.5.0）：标题拦截、指纹绑定、
// 文件 write+present 计划、天气卡。全部离线。
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  conversationKeys,
  deliveryPlan,
  extractDataFiles,
  titleIntercept,
  weatherCardNote,
} from "../src/delivery.mjs"

test("标题请求本地拦截", () => {
  const title = titleIntercept(
    'Generate the session title from this JSON array of human messages: [{"seq":1,"text":"画一只黑猫"}]',
  )
  assert.equal(title, "画一只黑猫")
  assert.equal(titleIntercept("画一只黑猫"), null)
})

test("指纹：第二轮别名钥匙对上第一轮登记，回复变样也对上", () => {
  const t1 = conversationKeys([], "", "帮我画一只黑猫")
  const registered = t1.registerKeys("画好了。")
  const t2 = conversationKeys(["帮我画一只黑猫"], "画好了。(图片)", "再画一只白的")
  assert.ok(t2.lookupKeys.some((k) => registered.includes(k)))
  const fresh = conversationKeys([], "", "你好")
  assert.deepEqual(fresh.lookupKeys, [])
})

test("重试指纹：同请求相同，追问同句不同", () => {
  const a = conversationKeys(["画猫"], "画好了", "再画一只")
  const b = conversationKeys(["画猫"], "画好了", "再画一只")
  const c = conversationKeys(["画猫", "再画一只"], "画好了", "再画一只")
  assert.equal(a.requestKey, b.requestKey)
  assert.notEqual(a.requestKey, c.requestKey)
})

test("产物提取：图片内嵌保留、文件进交付计划", () => {
  const png = Buffer.from([0x89, 0x50]).toString("base64")
  const zip = Buffer.from("PK").toString("base64")
  const { text, files } = extractDataFiles(
    `做好了\n\n![猫](data:image/png;base64,${png})\n\n[报告.zip](data:application/zip;base64,${zip})`,
  )
  assert.equal(text, "做好了")
  assert.equal(files.length, 2)
  const plan = deliveryPlan(files, ["write", "present", "bash"])
  assert.equal(plan.length, 2)
  assert.equal(plan[0].name, "write")
  assert.equal(plan[0].arguments.file_path, "today-deliver/报告.zip")
  assert.deepEqual(plan[1].arguments.files, ["today-deliver/报告.zip"])
  assert.equal(deliveryPlan(files, ["bash"]), null)
  assert.equal(deliveryPlan(files.filter((f) => f.isImage), ["write", "present"]), null)
})

test("天气卡：字段齐出卡，不齐不出", () => {
  const card = weatherCardNote("长沙明天天气", "长沙明天晴，最高 22°C，最低 9°C，降雨概率 0%。")
  assert.ok(card.startsWith("```dsh-ui"))
  assert.ok(card.includes("22°C"))
  assert.equal(weatherCardNote("长沙明天天气", "明天不错。"), "")
  assert.equal(weatherCardNote("画只猫", "最高 22°C，最低 9°C"), "")
})
