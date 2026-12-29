import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, normalize, sep } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import Ajv2020 from 'ajv/dist/2020.js'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replace(/^\uFEFF/, '')
const llmTruncated = { LlmTruncatedError: class extends Error {} }
const llmFramework = {
  renderPromptMessages: (prompt, variables) => prompt.messages.map(message => ({ ...message,
    content: message.content.replace(/{{\s*(\w+)\s*}}/g, (_, key) => variables[key] ?? prompt.variables?.optional?.[key] ?? ''),
  })),
}
function loadTs(path, imports = {}, cache = new Map()) {
  if (cache.has(path)) return cache.get(path)
  const module = { exports: {} }
  cache.set(path, module.exports)
  const source = read(path)
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  runInNewContext(compiled, {
    module, exports: module.exports,
    require: name => {
      if (name in imports) return imports[name]
      if (name.endsWith('contentFormat')) return contentFormat()
      if (name.endsWith('examStructure')) return examStructure()
      if (name.endsWith('llmClient')) return llmTruncated
      if (name.endsWith('llmFramework')) return llmFramework
      if (name.startsWith('.')) {
        const resolved = normalize(join(dirname(path), name)).split(sep).join('/')
        return loadTs(resolved.endsWith('.ts') ? resolved : resolved + '.ts', imports, cache)
      }
      return require(name)
    },
  })
  cache.set(path, module.exports)
  return module.exports
}
let contentFormatModule
let examStructureModule
const contentFormat = () => (contentFormatModule ??= loadTs('src/utils/contentFormat.ts'))
const examStructure = () => (examStructureModule ??= loadTs('src/utils/examStructure.ts'))
const { convertDocumentToQuestionBank, buildChunks, resolveMaterialsText, toSourceLines } = loadTs('src/services/questionBankConverter.ts', {})
const { matchAnswerSections } = loadTs('src/services/converter/stages.ts', {})
const schema = JSON.parse(read('public/config/schemas/question-bank.schema.json'))
const validate = new Ajv2020({ strict: false }).compile(schema)
const prompts = Object.fromEntries(['analyze', 'convert', 'answer-match', 'repair'].map(step => [step,
  JSON.parse(read(`public/config/llm/prompts/question-bank-${step}.prompt.json`)),
]))

async function convertCase(questions, matches) {
  let matchingCalls = 0
  const result = await convertDocumentToQuestionBank({
    framework: { framework: { input: {}, pipeline: [] }, prompts, outputSchema: schema },
    sourceName: 'generic-mixed-study-document.txt', sourceText: '第一章练习\n1. 请选择原文选项\n另一道实际试题\n参考解答与步骤\n原文解答\n后续解析',
    maxOutputTokens: 10000, resolveImagePath: id => id, log: () => {},
    validate: value => ({ valid: validate(value), errors: JSON.stringify(validate.errors) }),
    client: { chat: async (messages, options) => {
      let response
      if (options.label === '结构分析') response = { sections: [
        { startLine: 1, endLine: 3, role: 'questions', title: '第一章' },
        { startLine: 4, endLine: 6, role: 'answers', title: '第一章参考解答与步骤' },
      ] }
      else if (options.label.startsWith('答案匹配')) { matchingCalls++; response = { answers: matches } }
      else if (options.label.startsWith('分段')) response = { questions }
      else throw new Error(`Unexpected request ${options.label}`)
      return { content: JSON.stringify(response) }
    } },
  })
  return { result, matchingCalls }
}
const choice = extra => ({ startLine: 2, endLine: 2, sourceNumber: '1', type: 'single',
  content: '请选择原文选项', options: { A: '原文甲', B: '原文乙' }, answer: 'A', ...extra })

test('已有行内答案仍补独立解析，解析单独返回时不丢弃、不修改原答案', async () => {
  const { result, matchingCalls } = await convertCase([choice()], [{ key: '1', explanation: '依据：原文说明甲。\n排除：乙与条件不符。' }])
  assert.equal(matchingCalls, 1)
  assert.equal(result.questions[0].answer, 'A')
  assert.match(result.questions[0].explanation, /依据.*\n排除/)
  assert.equal(result.stats.answersMatched, 0, '补解析不应虚增补答案数量')
})

test('补解析时不覆盖已有答案；已有完整答案解析无需重复匹配', async () => {
  const { result } = await convertCase([choice()], [{ key: '1', answer: 'B', explanation: '原文解析' }])
  assert.equal(result.questions[0].answer, 'A')
  assert.equal(result.questions[0].explanation, '原文解析')
  const complete = await convertCase([choice({ explanation: '保留已有完整解析' })], [])
  assert.equal(complete.matchingCalls, 0)
  assert.equal(complete.result.questions[0].explanation, '保留已有完整解析')
})

test('开放题参考解答正常回填；只有解析没有答案时不伪造解答', async () => {
  const open = choice({ type: 'short-answer', options: undefined, answer: '', content: '按原文要求说明实验过程' })
  const { result } = await convertCase([open], [{ key: '1', answer: '原文参考步骤：先观察，再记录。', explanation: '评分依据：记录过程完整。' }])
  assert.match(result.questions[0].answer, /原文参考步骤/)
  assert.equal(result.stats.answersMatched, 1)
  const explanationOnly = await convertCase([open], [{ key: '1', explanation: '原文仅说明评价标准。' }])
  assert.equal(explanationOnly.result.questions[0].answer, '')
  assert.equal(explanationOnly.result.questions[0].explanation, '原文仅说明评价标准。')
})

test('综合题已有小问答案仍保留独立小问解析，未知 key 不回填', async () => {
  const compound = choice({ type: 'compound', options: undefined, answer: '', scenario: '实验材料',
    subQuestions: [{ id: 1, type: 'fill', content: '观察结果', answer: '原文结果' }],
  })
  const { result } = await convertCase([compound], [
    { key: '1.1', explanation: '依据：材料中的实验记录。' },
    { key: '999', answer: '假答案', explanation: '不能写入' },
  ])
  assert.equal(result.questions[0].subQuestions[0].answer, '原文结果')
  assert.match(result.questions[0].explanation, /（1）依据/)
  assert.doesNotMatch(JSON.stringify(result.questions), /假答案|不能写入/)
})

test('resolveMaterialsText 解析单/多行号范围与前邻 materials 区段并注入 convert', async () => {
  const lines = toSourceLines(['材料甲一', '材料甲二', '材料甲三', '1. 题目一', '2. 题目二', '材料乙一', '材料乙二'].join('\n'))
  const materialSection = { startLine: 1, endLine: 3, role: 'materials', title: '材料', hint: '' }
  const questionSection = { startLine: 4, endLine: 5, role: 'questions', title: '题目', hint: '', materialsRange: '1-3' }
  const singleText = resolveMaterialsText(
    { label: '分段 1/1', lines: lines.slice(3, 5), continuation: [], sections: [questionSection] },
    lines, [materialSection, questionSection],
  )
  assert.match(singleText, /^1\| 材料甲一\n2\| 材料甲二\n3\| 材料甲三$/)

  const multiLines = toSourceLines(['材料一', '材料二', '1. 题目一', '2. 题目二', '材料五', '材料六'].join('\n'))
  const multiQuestion = { startLine: 3, endLine: 4, role: 'questions', title: '题目', hint: '', materialsRange: '1-2, 5-6' }
  const multiText = resolveMaterialsText(
    { label: '分段 1/1', lines: multiLines.slice(2, 4), continuation: [], sections: [multiQuestion] },
    multiLines, [multiQuestion],
  )
  for (const expected of ['1| 材料一', '2| 材料二', '5| 材料五', '6| 材料六']) assert.ok(multiText.includes(expected), `缺少材料行：${expected}`)
  assert.doesNotMatch(multiText, /3\| 1\. 题目一/)

  const prevMaterials = { startLine: 1, endLine: 2, role: 'materials', title: '材料', hint: '' }
  const prevQuestion = { startLine: 3, endLine: 4, role: 'questions', title: '题目', hint: '' }
  const prevText = resolveMaterialsText(
    { label: '分段 1/1', lines: multiLines.slice(2, 4), continuation: [], sections: [prevQuestion] },
    multiLines, [prevMaterials, prevQuestion],
  )
  assert.match(prevText, /1\| 材料一/)
  assert.match(prevText, /2\| 材料二/)

  const materialA = `阅读材料第一行 ${'甲'.repeat(700)}`
  const materialB = `阅读材料第二行 ${'乙'.repeat(700)}`
  const convertMessages = []
  const result = await convertDocumentToQuestionBank({
    framework: { framework: { input: { chunking: { enabled: true, maxCharacters: 1200, outputTokenRatio: 0.6 } }, pipeline: [] }, prompts, outputSchema: schema },
    sourceName: 'materials.txt', sourceText: [materialA, materialB, '1. 题目一', 'A. 甲  B. 乙'].join('\n'),
    maxOutputTokens: 10000, resolveImagePath: id => id, log: () => {},
    validate: value => ({ valid: validate(value), errors: JSON.stringify(validate.errors) }),
    client: { chat: async (messages, options) => {
      let response
      if (options.label === '结构分析') response = { sections: [
        { startLine: 1, endLine: 2, role: 'materials', title: '阅读材料', hint: '' },
        { startLine: 3, endLine: 4, role: 'questions', title: '题目', hint: '', materialsLineRange: '1-2' },
      ] }
      else if (options.label.startsWith('分段')) {
        convertMessages.push(messages.map(message => message.content).join('\n'))
        response = { questions: [choice({ startLine: 3, endLine: 4 })] }
      } else throw new Error(`Unexpected request ${options.label}`)
      return { content: JSON.stringify(response) }
    } },
  })
  assert.equal(result.questions.length, 1)
  assert.ok(convertMessages.some(content => content.includes('<shared_materials>') && content.includes('阅读材料第一行')))
})

test('buildChunks 不在代码围栏内切分且不把复合题小问当作大题切分点', () => {
  const codeLines = toSourceLines(['1. 阅读程序', '```c', 'int main() {', '  return 0;', '}', '```', '2. 下一题', '3. 第三题'].join('\n'))
  const codeChunks = buildChunks(codeLines, [{ startLine: 1, endLine: codeLines.length, role: 'questions', title: '题目', hint: '' }], 36)
  assert.ok(codeChunks.length >= 2)
  for (const chunk of codeChunks) {
    const fences = chunk.lines.filter(line => /^\s*```/.test(line.text)).length
    assert.equal(fences % 2, 0, '代码围栏必须成对出现在同一分段')
  }
  const codeChunk = codeChunks.find(chunk => chunk.lines.some(line => line.text.includes('```c')))
  assert.ok(codeChunk?.lines.some(line => line.text.trim() === '```'))

  const compoundLines = toSourceLines([
    '1. 综合题：阅读材料并回答下列问题（题干较长较长较长）',
    '（1）第一问（小问内容）',
    '（2）第二问（小问内容）',
    '（3）第三问（小问内容）',
    '2. 下一道综合题',
    '（1）下一题第一问',
    '3. 第三题',
  ].join('\n'))
  const compoundChunks = buildChunks(compoundLines, [{ startLine: 1, endLine: compoundLines.length, role: 'questions', title: '', hint: '' }], 60)
  assert.ok(compoundChunks.length >= 2)
  for (const chunk of compoundChunks.slice(1)) {
    assert.doesNotMatch(chunk.lines[0].text, /^[（(]\d+[)）]/, '不能从小问编号开始新分段')
  }
  assert.ok(compoundChunks[0].lines.some(line => line.number === 1))
  assert.ok(compoundChunks[0].lines.some(line => line.number === 2))
})

test('答案匹配发送完整 preview 与 optionPreview，并分片匹配超长多区段答案区', async () => {
  const lines = toSourceLines('答案区\n1. A 解析\n答案区二\n2. B 解析'.split('\n').join('\n'))
  const makeContext = (contextLines, sections, chat) => ({
    sections, prompts, lines: contextLines,
    docSignature: { answerMarkerSamples: [] },
    settings: {}, concurrency: 2, log: () => {},
    chat, validateRecord: async () => ({ valid: true, errors: '' }),
    stats: { answersMatched: 0 }, signal: undefined,
  })

  const longContent = '这是用于验证预览长度的题干内容'.repeat(10)
  const previewDraft = {
    record: { type: 'single', content: longContent, format: 'markdown', options: { A: '选项甲', B: '选项乙', C: '选项丙' }, answer: '' },
    startLine: 1, endLine: 1, sourceNumber: '1', section: '第一章',
  }
  let sentVariables
  const previewContext = makeContext(lines, [{ startLine: 1, endLine: 4, role: 'answers', title: '答案', hint: '' }],
    async (prompt, variables) => {
      sentVariables = variables
      return JSON.stringify({ answers: [{ key: '1', answer: 'A', explanation: '原文解析' }] })
    })
  await matchAnswerSections(previewContext, [previewDraft])
  const sent = JSON.parse(sentVariables.questionsJson)
  assert.equal(sent[0].preview.length, 140)
  assert.equal(sent[0].optionPreview, 'A. 选项甲 | B. 选项乙')
  assert.equal(previewDraft.record.answer, 'A')

  const filler = '解析填充文字'.repeat(50)
  const longSource = []
  for (let index = 0; index < 70; index += 1) longSource.push(index === 0 ? `答案区一 1. A ${filler}` : `${filler}-${index}`)
  for (let index = 0; index < 70; index += 1) longSource.push(index === 0 ? `答案区二 2. B ${filler}` : `${filler}-${index}`)
  const longLines = toSourceLines(longSource.join('\n'))
  const longSections = [
    { startLine: 1, endLine: 70, role: 'answers', title: '答案区一', hint: '' },
    { startLine: 71, endLine: 140, role: 'answers', title: '答案区二', hint: '' },
  ]
  const shardCalls = []
  const longDrafts = [1, 2].map(number => ({
    record: { type: 'single', content: `题目${number}`, format: 'markdown', options: { A: '甲', B: '乙' }, answer: '' },
    startLine: number, endLine: number, sourceNumber: String(number), section: '题目',
  }))
  const longContext = makeContext(longLines, longSections, async (prompt, variables) => {
    shardCalls.push(variables.answerText)
    if (variables.answerText.includes('答案区一 1. A')) return JSON.stringify({ answers: [{ key: '1', answer: 'A', explanation: '解析一' }] })
    if (variables.answerText.includes('答案区二 2. B')) return JSON.stringify({ answers: [{ key: '2', answer: 'B', explanation: '解析二' }] })
    return JSON.stringify({ answers: [] })
  })
  await matchAnswerSections(longContext, longDrafts)
  assert.ok(shardCalls.length > 2, '超长多区段答案区应分片发送')
  assert.ok(shardCalls.every(text => text.length <= 12500))
  assert.ok(shardCalls.some(text => text.includes('答案区一 1. A') && !text.includes('答案区二 2. B')))
  assert.ok(shardCalls.some(text => text.includes('答案区二 2. B') && !text.includes('答案区一 1. A')))
  assert.equal(longDrafts[0].record.answer, 'A')
  assert.equal(longDrafts[1].record.answer, 'B')
  assert.equal(longContext.stats.answersMatched, 2)
})
