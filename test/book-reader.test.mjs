import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { schemaToSettings } from 'aurabot'
import { name, version, description, config, apply, toolNames, toolSummary } from '../lib/index.js'

const LONG_TEXT = [
  '第一章 初见',
  '这是一段很长的正文，用来验证投喂后自动切分是否正常。句子与句子之间用句号断开，切分时会优先选择段落或句号。'.repeat(24),
  '第二章 再会',
  '关键词星舰在这一章出现了，方便后面测试全文检索。机器人读到这里时应该能记住进度和感想。'.repeat(24),
].join('\n\n')

const DEFAULT_WHERE = () => ({
  sessionId: 'session-1',
  target: { type: 'group', id: 'group-1', platform: 'qq', botId: 'bot-1' },
  session: { authority: 4, userId: '10001', messageId: 'm-1' },
})

const MANY_CHUNKS_TEXT = Array.from({ length: 24 }, (_, index) => [
  `第${index + 1}章 段落${index + 1}`,
  '这一段写的是论坛里的讨论和人物当时的动作，机器人只能写读到的内容，不能猜后面的故事。'.repeat(20),
].join('\n')).join('\n\n')

function boot(dataRoot, settings = {}, env = {}) {
  let toolFactory
  let toolNamesSeen
  const middlewares = []
  const commands = new Map()
  const routes = new Map()
  const logs = []
  const thinks = []
  let live = { chunkChars: 500, extensions: '.txt,.md', ...settings }
  const thinkReply = settings.thinkReply

  const builder = (signature, desc) => {
    const command = {
      signature,
      desc,
      aliases: [],
      authority: 1,
      action: null,
      alias(...names) {
        this.aliases.push(...names)
        return this
      },
      authority(level) {
        this.authorityValue = level
        return this
      },
      description(text) {
        this.desc = text
        return this
      },
      usage() {
        return this
      },
      action(fn) {
        this.action = fn
        commands.set(signature.split(' ')[0], fn)
        return this
      },
      dispose() {},
    }
    return command
  }

  const register = (method) => (path, handler) => {
    routes.set(`${method} ${path}`, handler)
    return () => {}
  }

  const ctx = {
    logger: {
      info(...args) { logs.push(args.map(String).join(' ')) },
      warn(...args) { logs.push(args.map(String).join(' ')) },
      error(...args) { logs.push(args.map(String).join(' ')) },
    },
    dataDir: (...parts) => join(dataRoot, ...parts),
    tool(factory, names) {
      toolFactory = factory
      toolNamesSeen = names
      return () => {}
    },
    middleware(fn, options) {
      middlewares.push({ fn, options })
      return () => {}
    },
    command(signature, desc) {
      return builder(signature, desc)
    },
    server: {
      body: async (request) => request?.body ?? {},
      get: register('GET'),
      post: register('POST'),
      put: register('PUT'),
      patch: register('PATCH'),
      delete: register('DELETE'),
    },
    chat: {
      persona: { current: () => env.persona ?? '小鲸鱼：说话软乎乎，喜欢用“我”开头。' },
    },
    chatLog: {
      read: async () => env.chatLines ?? [
        { t: Date.now(), target: { type: 'group', id: 'group-1' }, who: '群友', text: '我今天也太困了吧' },
        { t: Date.now(), target: { type: 'group', id: 'group-1' }, who: '我', text: '我先去眯一会儿哈' },
      ],
      append: async () => true,
    },
    on() {
      return () => {}
    },
    collect() {},
    think: async (bot, channel, prompt, options = {}) => {
      thinks.push({ bot, channel, prompt, options })
      if (thinkReply !== undefined) return thinkReply
      return String(options.title ?? '').endsWith('读后感')
        ? '这是整合后的读后感：人物在困境里做出选择。'
        : '这是分批读后感：情节推进并把伏笔埋下。'
    },
  }
  Object.defineProperty(ctx, 'config', { get: () => live })

  apply(ctx, live)

  return {
    commands,
    logs,
    middlewares,
    routes,
    thinks,
    get toolNamesSeen() { return toolNamesSeen },
    tools(where = DEFAULT_WHERE()) {
      return toolFactory(where)
    },
    setConfig(next) {
      live = { ...live, ...next }
    },
  }
}

function fileElement(filePath, fileName = '三体.txt', size = 0) {
  return {
    type: 'file',
    attrs: { url: pathToFileURL(filePath).href, name: fileName, size },
  }
}

function makeSession(elements = [], options = {}) {
  const sent = []
  const questions = []
  const replies = [...(options.replies ?? [])]
  const session = {
    elements,
    authority: options.authority ?? 4,
    userId: '10001',
    userName: '主人',
    channelId: 'group-1',
    type: options.type ?? 'group',
    isPrivate: (options.type ?? 'group') === 'private',
    bot: { platform: 'qq', id: 'bot-1' },
    send: async (text) => {
      sent.push(String(text))
      return []
    },
    prompt: async (_timeout, opts) => {
      if (opts?.question !== undefined) {
        questions.push(String(opts.question))
        sent.push(String(opts.question))
      }
      return replies.shift() ?? null
    },
  }
  return { session, sent, questions }
}

async function tempRoot() {
  return mkdtemp(join(tmpdir(), 'book-reader-'))
}

async function feed(app, root, { fileName = '三体.txt', text = LONG_TEXT, authority = 4 } = {}) {
  const source = join(root, `${fileName}.source`)
  await writeFile(source, text, 'utf8')
  const { session, sent } = makeSession([fileElement(source, fileName)], { authority })
  let passedNext = false
  await app.middlewares[0].fn(session, async () => {
    passedNext = true
  })
  return { passedNext, sent }
}

function findTool(tools, toolName) {
  return tools.find((tool) => tool.name === toolName)
}

test('导出 V2 入口、工具概览和完整配置字段', () => {
  assert.equal(name, 'book-reader')
  assert.equal(version, '2.7.0')
  assert.match(description, /投喂/)
  assert.deepEqual([...toolNames], ['book_list', 'book_catalog', 'book_read', 'book_search', 'reading_memory'])
  assert.match(toolSummary({ tools: [...toolNames] }), /不发送任何消息|不发送消息/)
  const keys = schemaToSettings(config).map((field) => field.key)
  for (const key of [
    'extensions', 'chunkChars', 'maxFileMB', 'searchLimit', 'snippetChars',
    'groupAccess', 'ingestEnabled', 'uploadMinAuthority', 'ingestReply', 'autoRemember',
    'maxReadChunks', 'reviewsEnabled', 'reviewEveryChunks', 'sendReview', 'reviewMinChars', 'reviewMaxChars', 'bookshelf',
  ]) {
    assert.ok(keys.includes(key), `缺少配置字段 ${key}`)
  }
  const maxField = schemaToSettings(config).find((field) => field.key === 'maxReadChunks')
  assert.equal(maxField?.default, 10)
  assert.equal(maxField?.max, 1000)
  const everyField = schemaToSettings(config).find((field) => field.key === 'reviewEveryChunks')
  assert.equal(everyField?.default, 5)
  const minField = schemaToSettings(config).find((field) => field.key === 'reviewMinChars')
  const maxField2 = schemaToSettings(config).find((field) => field.key === 'reviewMaxChars')
  assert.equal(minField?.default, 80)
  assert.equal(maxField2?.default, 150)
})

test('投喂文件会自动切分入库、回执并终止消息管线', async () => {
  const root = await tempRoot()
  const app = boot(root)
  const { passedNext, sent } = await feed(app, root)

  assert.equal(passedNext, false)
  assert.equal(sent.length, 1)
  assert.match(sent[0], /已把《三体》放进书架并切成 \d+ 段/)
  const dir = join(root, 'book-reader', 'books', '三体.txt')
  const files = await readdir(join(dir, 'chunks'))
  assert.ok(files.length > 1)
  assert.equal(files[0], '0001.txt')
  const first = await readFile(join(dir, 'chunks', '0001.txt'), 'utf8')
  assert.ok(first.length > 0 && first.length <= 500)
  const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8'))
  assert.equal(meta.chunks.length, files.length)
  assert.ok(meta.chapters.length >= 2)
})

test('同一本书重复投喂不会重复入库', async () => {
  const root = await tempRoot()
  const app = boot(root)
  await feed(app, root)
  const second = await feed(app, root)
  assert.match(second.sent[0], /已在书架，没有重复添加/)
  const books = await findTool(app.tools(), 'book_list').execute({})
  assert.equal(books.books.length, 1)
})

test('权限不足的投喂不入库，继续走消息管线', async () => {
  const root = await tempRoot()
  const app = boot(root)
  const { passedNext, sent } = await feed(app, root, { authority: 1 })
  assert.equal(passedNext, true)
  assert.deepEqual(sent, [])
  const books = await findTool(app.tools(), 'book_list').execute({})
  assert.equal(books.books.length, 0)
})

test('不支持的扩展名不入库', async () => {
  const root = await tempRoot()
  const app = boot(root)
  const { passedNext } = await feed(app, root, { fileName: '画册.pdf' })
  assert.equal(passedNext, true)
})

test('工具能列书、读分段、看目录并检索', async () => {
  const root = await tempRoot()
  const app = boot(root)
  await feed(app, root)
  const tools = app.tools()

  const list = await findTool(tools, 'book_list').execute({})
  assert.equal(list.books.length, 1)
  assert.equal(list.books[0].title, '三体')

  const catalog = await findTool(tools, 'book_catalog').execute({ book: '三体' })
  assert.equal(catalog.ok, true)
  assert.ok(catalog.chapters.some((chapter) => chapter.title.includes('第二章')))

  const read = await findTool(tools, 'book_read').execute({ book: '三体', chunk: 1 })
  assert.equal(read.ok, true)
  assert.equal(read.chunk, 1)
  assert.ok(read.text.includes('第一章'))
  assert.equal(read.remembered, true)

  const search = await findTool(tools, 'book_search').execute({ keyword: '星舰' })
  assert.equal(search.ok, true)
  assert.ok(search.count >= 1)
  assert.match(search.hits[0].snippet, /星舰/)

  const invalid = await findTool(tools, 'book_read').execute({ book: '../etc/passwd' })
  assert.equal(invalid.ok, false)
})

test('读过的进度和感想会持久化，下次 boot 仍能读到', async () => {
  const root = await tempRoot()
  const first = boot(root)
  await feed(first, root)
  const where = DEFAULT_WHERE()
  await findTool(first.tools(where), 'book_read').execute({ book: '三体', chunk: 3 })

  const add = await findTool(first.tools(where), 'reading_memory').execute({
    action: 'add_thought',
    book: '三体',
    chunk: 3,
    thought: '这里的人物关系开始变复杂了',
  })
  assert.equal(add.ok, true)
  assert.equal(add.thoughts.at(-1).text, '这里的人物关系开始变复杂了')

  const saved = JSON.parse(await readFile(join(root, 'book-reader', 'memory.json'), 'utf8'))
  const memory = saved.scopes[`chat:${where.sessionId}`].books['三体.txt']
  assert.equal(memory.chunk, 3)
  assert.equal(memory.thoughts.length, 1)

  const second = boot(root)
  const get = await findTool(second.tools(where), 'reading_memory').execute({ action: 'get', book: '三体' })
  assert.equal(get.memory.chunk, 3)
  assert.equal(get.memory.thoughts[0].text, '这里的人物关系开始变复杂了')

  const set = await findTool(second.tools(where), 'reading_memory').execute({
    action: 'set_progress', book: '三体', chunk: 5,
  })
  assert.equal(set.chunk, 5)
  const forget = await findTool(second.tools(where), 'reading_memory').execute({ action: 'forget' })
  assert.equal(forget.ok, true)
})

test('关闭群聊访问后，工具只在私聊可见', async () => {
  const root = await tempRoot()
  const app = boot(root, { groupAccess: false })
  assert.equal(app.tools(DEFAULT_WHERE()), null)
  const privateWhere = DEFAULT_WHERE()
  privateWhere.target = { ...privateWhere.target, type: 'private' }
  assert.equal(app.tools(privateWhere).length, 5)
})

test('用户指令能列书、读书、搜书和看记忆', async () => {
  const root = await tempRoot()
  const app = boot(root)
  await feed(app, root)

  const { session, sent } = makeSession()
  await app.commands.get('books')({ session })
  assert.match(sent.at(-1), /书架（1 本）/)

  await app.commands.get('read')({ session }, '三体 2')
  assert.match(sent.at(-1), /整合后的读后感/)
  assert.ok(!sent.some((text) => text.includes('这是一段很长的正文')))

  await app.commands.get('booksearch')({ session }, '星舰')
  assert.match(sent.at(-1), /星舰/)

  await app.commands.get('memory')({ session })
  assert.match(sent.at(-1), /读到第 2 段/)
})

test('工具与指令支持一次读取多段区间并记录最后进度', async () => {
  const root = await tempRoot()
  const app = boot(root)
  await feed(app, root)
  const tools = app.tools()

  const range = await findTool(tools, 'book_read').execute({ book: '三体', chunk: '1-3' })
  assert.equal(range.ok, true)
  assert.deepEqual(range.readChunks, [1, 2, 3])
  assert.equal(range.chunk, 3)
  assert.ok(range.text.includes('【第 1 段'))
  assert.ok(range.text.includes('【第 3 段'))
  assert.equal(range.remembered, true)

  const pick = await findTool(tools, 'book_read').execute({ book: '三体', chunk: '1,4' })
  assert.equal(pick.ok, true)
  assert.deepEqual(pick.readChunks, [1, 4])

  const invalid = await findTool(tools, 'book_read').execute({ book: '三体', chunk: '1-x' })
  assert.equal(invalid.ok, false)

  const { session, sent } = makeSession()
  await app.commands.get('read')({ session }, '三体 2-4')
  assert.equal(sent.length, 2)
  assert.match(sent[0], /开始读《三体》第 2-4 段/)
  assert.match(sent[1], /整合后的读后感/)
  assert.ok(!sent.some((text) => text.includes('这是一段很长的正文')))
  assert.ok(app.thinks.some((call) => call.prompt.includes('【第 4 段】')))
  assert.ok(app.thinks.some((call) => call.prompt.includes('【小鲸鱼口吻】')))
  assert.ok(app.thinks.some((call) => call.prompt.includes('80～150 字')))
  await app.commands.get('memory')({ session })
  assert.match(sent.at(-1), /读到第 4 段/)
})

test('/读书 无参数时引导选书、选段数并读取', async () => {
  const root = await tempRoot()
  const app = boot(root)
  await feed(app, root)
  const { session, sent, questions } = makeSession([], { replies: ['1-2'] })
  await app.commands.get('read')({ session })

  assert.match(sent[0], /书架里只有《三体》/)
  assert.match(questions[0], /回复要读的段数/)
  assert.match(sent[2], /开始读《三体》第 1-2 段/)
  assert.match(sent[3], /整合后的读后感/)
  assert.ok(!sent.some((text) => text.includes('这是一段很长的正文')))
  const memoryFile = JSON.parse(await readFile(join(root, 'book-reader', 'memory.json'), 'utf8'))
  const thought = memoryFile.scopes['chat:group-1'].books['三体.txt'].thoughts[0]
  assert.match(thought.text, /【第 1-2 段[^\]]*】这是分批读后感/)
  await app.commands.get('memory')({ session })
  assert.match(sent.at(-1), /读到第 2 段/)
})

test('读后感频率、发送开关与启用开关可分别控制', async () => {
  const root = await tempRoot()
  const app = boot(root, { reviewEveryChunks: 2, sendReview: false })
  await feed(app, root)
  const { session, sent } = makeSession()
  await app.commands.get('read')({ session }, '三体 1-5')

  assert.equal(app.thinks.length, 4)
  assert.match(sent.at(-1), /读后感已存入记忆，未发送/)
  assert.ok(!sent.some((text) => text.includes('这是整合后的读后感')))
  const memoryFile = JSON.parse(await readFile(join(root, 'book-reader', 'memory.json'), 'utf8'))
  assert.equal(memoryFile.scopes['chat:group-1'].books['三体.txt'].thoughts.length, 3)

  app.setConfig({ reviewsEnabled: false })
  const off = makeSession()
  await app.commands.get('read')({ session: off.session }, '三体 1')
  assert.match(off.sent.at(-1), /读后感功能已关闭/)
  assert.equal(app.thinks.length, 4)
})

test('模型没产出读后感时不会用插件兜底文本', async () => {
  const root = await tempRoot()
  const app = boot(root, { thinkReply: '' })
  await feed(app, root)
  const { session, sent } = makeSession()
  await app.commands.get('read')({ session }, '三体 1-2')

  assert.match(sent.at(-1), /读后感生成失败：这次没有生成任何读后感/)
  let saved = null
  try {
    saved = JSON.parse(await readFile(join(root, 'book-reader', 'memory.json'), 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  assert.equal(saved?.scopes?.['chat:group-1']?.books?.['三体.txt']?.thoughts?.length ?? 0, 0)
})

test('读后感提示词带上人设、最近语气、本次正文和禁词', async () => {
  const persona = '小鲸鱼角色卡：胆小但嘴硬，爱用“啊”和“我先说”。'
  const chatLines = [
    { t: Date.now(), target: { type: 'group', id: 'group-1' }, who: '群友', text: '刚才那个帖子你也看了吗' },
    { t: Date.now(), target: { type: 'group', id: 'group-1' }, who: '我', text: '我先说，我不太敢讲啦' },
  ]
  const root = await tempRoot()
  const app = boot(root, {}, { persona, chatLines })
  await feed(app, root)
  const { session } = makeSession()
  await app.commands.get('read')({ session }, '三体 1')

  for (const call of app.thinks) {
    assert.ok(call.prompt.includes(persona), '提示词缺少小鲸鱼角色卡')
    assert.ok(call.prompt.includes('刚才那个帖子你也看了吗'), '提示词缺少最近聊天语气')
    assert.ok(call.prompt.includes('不许混入后文') || call.prompt.includes('不得补充'), '提示词缺少忠于本次正文的约束')
    assert.ok(call.prompt.includes('核心冲突'), '提示词缺少八股禁词')
    assert.ok(call.prompt.includes('第一人称'), '提示词缺少口吻约束')
  }
  assert.ok(app.thinks[0].prompt.includes('【第 1 段】'))
})

test('请求超过单次上限会明说剩余段数，取消时不读不发', async () => {
  const root = await tempRoot()
  const app = boot(root)
  await feed(app, root, { text: MANY_CHUNKS_TEXT })
  const { session, sent, questions } = makeSession([], { replies: ['取消'] })
  await app.commands.get('read')({ session }, '三体 1-12')

  assert.match(questions[0], /共 12 段，一次最多 10 段，本次只读 1-10，剩 11-12 共 2 段未读，是否继续？/)
  assert.match(sent.at(-1), /已取消/)
  assert.equal(app.thinks.length, 0)
})

test('确认继续后读完剩余段，但只发一条读后感', async () => {
  const root = await tempRoot()
  const app = boot(root)
  await feed(app, root, { text: MANY_CHUNKS_TEXT })
  const { session, sent, questions } = makeSession([], { replies: ['继续'] })
  await app.commands.get('read')({ session }, '三体 1-12')

  assert.match(questions[0], /剩 11-12 共 2 段未读/)
  assert.equal(sent.filter((text) => text.includes('这是整合后的读后感')).length, 1)
  assert.ok(app.thinks.some((call) => call.prompt.includes('【第 12 段】')))
  const memoryFile = JSON.parse(await readFile(join(root, 'book-reader', 'memory.json'), 'utf8'))
  assert.equal(memoryFile.scopes['chat:group-1'].books['三体.txt'].chunk, 12)
})

test('带作者的文件名不会双层书名号，短书名也能找到', async () => {
  const root = await tempRoot()
  const app = boot(root)
  const { sent } = await feed(app, root, { fileName: '《神秘复苏》作者：佛前献花.txt' })
  assert.match(sent[0], /已把《神秘复苏（作者：佛前献花）》放进书架/)
  assert.ok(!sent[0].includes('《《'))
  const list = await findTool(app.tools(), 'book_list').execute({})
  assert.equal(list.books[0].title, '神秘复苏（作者：佛前献花）')
  const read = await findTool(app.tools(), 'book_read').execute({ book: '神秘复苏', chunk: 1 })
  assert.equal(read.ok, true)
})

test('/进度 和记忆工具能手动调章段且不覆盖旧进度、感想', async () => {
  const root = await tempRoot()
  const app = boot(root)
  await feed(app, root, { text: MANY_CHUNKS_TEXT })
  const where = { ...DEFAULT_WHERE(), sessionId: 'group-1' }
  await findTool(app.tools(where), 'book_read').execute({ book: '三体', chunk: 3 })
  await findTool(app.tools(where), 'reading_memory').execute({
    action: 'add_thought', book: '三体', chunk: 3, thought: '这里先记一下',
  })
  const catalog = await findTool(app.tools(where), 'book_catalog').execute({ book: '三体' })
  const chapter10 = catalog.chapters.find((item) => item.title.includes('第10章'))
  const set = await findTool(app.tools(where), 'reading_memory').execute({
    action: 'set_progress', book: '三体', chapter: '第10章',
  })
  assert.equal(set.chunk, chapter10.chunk)

  const { session, sent } = makeSession()
  const chapter12 = catalog.chapters.find((item) => item.title.includes('第12章'))
  await app.commands.get('progress')({ session }, '三体 第12章')
  assert.match(sent.at(-1), /进度手动调到/)

  await app.commands.get('memory')({ session })
  assert.match(sent.at(-1), new RegExp(`《三体》已读第 .+ 段，读到第 ${chapter12.chunk} 段，最近阅读`))
  const memoryFile = JSON.parse(await readFile(join(root, 'book-reader', 'memory.json'), 'utf8'))
  const entry = memoryFile.scopes['chat:group-1'].books['三体.txt']
  assert.equal(entry.chunk, chapter12.chunk)
  assert.equal(entry.thoughts.length, 1)
  assert.equal(entry.history[0].chunk, 3)
})

test('多本书时 /读书 无参数仍让用户按编号选书', async () => {
  const root = await tempRoot()
  const app = boot(root)
  await feed(app, root, { fileName: '甲.txt', text: LONG_TEXT })
  await feed(app, root, { fileName: '乙.txt', text: `${LONG_TEXT}\n\n第三章 另一个故事\n${'不一样的正文内容。'.repeat(40)}` })
  const { session, sent, questions } = makeSession([], { replies: ['2', '1'] })
  await app.commands.get('read')({ session })

  assert.ok(sent.some((text) => text.includes('1. 《乙》')))
  assert.match(questions[0], /编号或书名选书/)
  assert.match(sent.at(-1), /整合后的读后感/)
})

test('/status 与 /preview 路由可用且不改状态', async () => {
  const root = await tempRoot()
  const app = boot(root)
  await feed(app, root)

  const status = await app.routes.get('GET /status')()
  assert.equal(status.ok, true)
  assert.equal(status.books, 1)
  assert.ok(status.chunks > 1)

  const preview = await app.routes.get('POST /preview')({
    body: { text: LONG_TEXT, chunkChars: 600 },
  })
  assert.equal(preview.ok, true)
  assert.ok(preview.chunks.every((size) => size <= 600))

  const books = await findTool(app.tools(), 'book_list').execute({})
  assert.equal(books.books.length, 1)
})

test('读过的每段都会标记，书架和记忆里能看到已读区间', async () => {
  const root = await tempRoot()
  const app = boot(root)
  await feed(app, root)
  const where = { ...DEFAULT_WHERE(), sessionId: 'group-1' }
  const tools = app.tools(where)
  await findTool(tools, 'book_read').execute({ book: '三体', chunk: '1-3' })
  await findTool(tools, 'book_read').execute({ book: '三体', chunk: '5' })

  const summary = await findTool(tools, 'reading_memory').execute({ action: 'get', book: '三体' })
  assert.deepEqual(summary.memory.readChunks, [1, 2, 3, 5])
  assert.equal(summary.memory.chunk, 5)

  const { session, sent } = makeSession()
  await app.commands.get('books')({ session })
  assert.match(sent.at(-1), /已读1-3,5（4\/\d+）/)
})

test('/读书 回复继续会按上次进度接着读，工具默认也读下一段', async () => {
  const root = await tempRoot()
  const app = boot(root, { maxReadChunks: 3 })
  await feed(app, root, { fileName: '甲.txt', text: LONG_TEXT })
  await feed(app, root, { fileName: '乙.txt', text: MANY_CHUNKS_TEXT })
  const where = { ...DEFAULT_WHERE(), sessionId: 'group-1' }
  const tools = app.tools(where)
  await findTool(tools, 'book_read').execute({ book: '甲', chunk: '1-2' })
  await findTool(tools, 'book_read').execute({ book: '乙', chunk: '1' })

  const next = await findTool(tools, 'book_read').execute({ book: '乙' })
  assert.deepEqual(next.readChunks, [2, 3, 4])
  assert.equal(next.chunk, 4)

  const { session, sent, questions } = makeSession([], { replies: ['继续'] })
  await app.commands.get('read')({ session }, '继续')
  assert.match(sent[0], /接着上次读《乙》/)
  assert.match(questions[0], /上次读到第 4 段/)
  assert.match(sent[1], /回复 继续 就读第 5-7/)
  assert.match(sent[2], /开始读《乙》第 5/)

  const summary = await findTool(app.tools(where), 'reading_memory').execute({ action: 'get', book: '乙' })
  assert.deepEqual(summary.memory.readChunks, [1, 2, 3, 4, 5, 6, 7])
})

test('书架设置能筛选书籍、改显示名与编号，并按短编号选书', async () => {
  const root = await tempRoot()
  const app = boot(root)
  await feed(app, root, { fileName: '甲.txt', text: LONG_TEXT })
  await feed(app, root, { fileName: '乙.txt', text: `${LONG_TEXT}\n\n第三章 另一个故事\n${'不一样的正文内容。'.repeat(40)}` })

  app.setConfig({
    bookshelf: [
      { id: '乙.txt', title: '二哈', code: 'B', order: 1, enabled: true },
      { id: '甲.txt', title: '', code: 'A', order: 2, enabled: true },
    ],
  })
  const tools = app.tools()
  const list = await findTool(tools, 'book_list').execute({})
  assert.deepEqual(list.books.map((book) => book.title), ['二哈', '甲'])
  assert.equal(list.books[0].shelfCode, 'B')

  const read = await findTool(tools, 'book_read').execute({ book: 'B', chunk: 1 })
  assert.equal(read.ok, true)
  assert.equal(read.title, '二哈')

  app.setConfig({ bookshelf: [{ id: '甲.txt', title: '', code: 'A', order: 1, enabled: true }] })
  const filtered = await findTool(app.tools(), 'book_list').execute({})
  assert.equal(filtered.books.length, 1)
  assert.equal(filtered.books[0].title, '甲')
})
