import type { AppMode, Question, SubAnswer, SubQuestion, UserAnswer } from '../types'
import { stripMarkdown } from './markdownText'

export type AnswerSheetEntry = {
  userAnswer: UserAnswer
  isCorrect: boolean | null
  showResult?: boolean
  subAnswers?: Map<number, SubAnswer>
  subDrafts?: Record<number, string>
}

export function checkAnswer(q: Question, ua: UserAnswer): boolean {
  if (!ua || (Array.isArray(ua) && ua.length === 0)) return false
  let correct = q.answer
  let user = Array.isArray(ua) ? (ua as string[]).join('') : String(ua)
  if (q.answerFormat === 'markdown') { correct = stripMarkdown(correct); user = stripMarkdown(user) }
  switch (q.type) {
    case '多选题': return [...(Array.isArray(ua) ? ua : String(ua).split(''))].sort().join('') === q.answer.split('').sort().join('')
    case '填空题':
      if (q.answerDetail?.accepts?.length) {
        const trimmed = user.trim().toLowerCase()
        return q.answerDetail.accepts.some(answer => (q.answerFormat === 'markdown' ? stripMarkdown(answer) : answer).trim().toLowerCase() === trimmed)
      }
      return user.trim().toLowerCase() === correct.trim().toLowerCase()
    case '程序分析题': return user.trim() === correct.trim()
    default: return user.trim() === correct.trim()
  }
}

export function checkSubAnswer(sub: SubQuestion, ua: string): boolean {
  const correct = sub.answerFormat === 'markdown' ? stripMarkdown(sub.answer) : sub.answer
  const user = sub.answerFormat === 'markdown' ? stripMarkdown(ua) : ua
  if (!ua || !ua.trim()) return false
  const subType = sub.type || '文本题'
  switch (subType) {
    case '单选题':
      return ua.trim().toUpperCase() === sub.answer.trim().toUpperCase()
    case '多选题':
      return ua.split('').sort().join('') === sub.answer.split('').sort().join('')
    case '填空题':
      if (sub.answerDetail?.accepts?.length) {
        const trimmed = user.trim().toLowerCase()
        return sub.answerDetail.accepts.some(answer => (sub.answerFormat === 'markdown' ? stripMarkdown(answer) : answer).trim().toLowerCase() === trimmed)
      }
      return user.trim().toLowerCase() === correct.trim().toLowerCase()
    default: // 文本题
      return user.trim().toLowerCase() === correct.trim().toLowerCase() && user.trim() !== ''
  }
}

export function isAutoSubmitQuestion(mode: AppMode, q: Question): boolean {
  return ['practice', 'wrong', 'specialize'].includes(mode)
    && !['填空题', '程序分析题', '简答题', '编程题', '综合题', '综合应用题'].includes(q.type)
}

/** Apply the exam grading rules to the sheet and return the final score. */
export function gradeExamQuestions(questions: Question[], answerSheet: Map<number, AnswerSheetEntry>): number {
  let final = 0
  for (const q of questions) {
    const entry = answerSheet.get(q.number)
    if (q.subQuestions?.length) {
      const sa = new Map(entry?.subAnswers)
      for (const sub of q.subQuestions) {
        const draft = entry?.subDrafts?.[sub.id]
        if (!sa.has(sub.id) && draft?.trim()) {
          sa.set(sub.id, { userAnswer: draft, isCorrect: checkSubAnswer(sub, draft) })
        }
      }
      let cc = 0
      if (sa) for (const s of q.subQuestions) { if (sa.get(s.id)?.isCorrect === true) cc++ }
      if (!sa || sa.size === 0) {
        const ok = checkAnswer(q, entry?.userAnswer ?? null)
        answerSheet.set(q.number, { userAnswer: entry?.userAnswer ?? null, isCorrect: ok, showResult: true })
        if (ok) final++
      } else {
        answerSheet.set(q.number, { userAnswer: entry?.userAnswer ?? `复合题: ${cc}/${q.subQuestions.length} 正确`, isCorrect: cc === q.subQuestions.length, showResult: true, subAnswers: sa })
        if (cc === q.subQuestions.length) final++
      }
    } else {
      // 简答题不评判，不纳入分数
      const isShort = q.type === '简答题'
      const ok = isShort ? null : checkAnswer(q, entry?.userAnswer ?? null)
      answerSheet.set(q.number, { userAnswer: entry?.userAnswer ?? null, isCorrect: ok, showResult: true })
      if (ok === true) final++
    }
  }
  return final
}
