/** 去除 Markdown 标记，用于答案比对。 */
export function stripMarkdown(text: string): string {
  if (text == null) return ''
  let result = text
  result = result.replace(/```[^\n]*\r?\n([\s\S]*?)```/g, '$1')
  result = result.replace(/`([^`]+)`/g, '$1')
  result = result.replace(/\*\*([^*]+)\*\*/g, '$1')
  result = result.replace(/\*([^*]+)\*/g, '$1')
  result = result.replace(/^#{1,6}\s+/gm, '')
  result = result.replace(/<[^>]+>/g, '')
  result = result.replace(/\$\$([\s\S]*?)\$\$|\$([^$\n]+)\$|\\\(([\s\S]*?)\\\)|\\\[([\s\S]*?)\\\]/g,
    (_match, block: string, inline: string, parentheses: string, brackets: string) => block ?? inline ?? parentheses ?? brackets)
  result = result.replace(/([_^])\{([+-]?\d+)\}/g, '$1$2')
  result = result.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, (power) => '^' + [...power].map((character) =>
    '0123456789+-'['⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻'.indexOf(character)]).join(''))
  return result.trim()
}
