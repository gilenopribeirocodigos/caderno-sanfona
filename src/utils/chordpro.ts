import type { ChordData, LyricLine, LyricToken } from '@/types'
import { transposeChord } from './chords'

const SECTION_PREFIX = '## '

/** Converte texto em formato ChordPro (item 37) em linhas estruturadas para renderização. */
export function parseChordPro(source: string): LyricLine[] {
  return source.split('\n').map(parseLine)
}

/** Identidade só do texto de uma linha (sem os acordes) — usada pra achar
 * linhas "iguais" em outro ponto da música (item 190, copiar cifra). */
export function lineTextKey(line: LyricLine): string {
  return line.tokens.map((t) => t.text).join(' ')
}

function parseLine(rawLine: string): LyricLine {
  if (rawLine.startsWith(SECTION_PREFIX)) {
    return { section: rawLine.slice(SECTION_PREFIX.length).trim(), tokens: [] }
  }
  if (rawLine.trim() === '') return { tokens: [] }

  const words = rawLine.trim().split(/\s+/)
  const tokens: LyricToken[] = words.map(parseWord)
  return { tokens }
}

/** Uma "palavra" pode ter mais de um acorde grudado em posições diferentes
 * (ex: "Mo[G]re[Am]na", acorde na 2ª e 3ª sílaba) — separa em pedaços,
 * um por sílaba marcada, pra permitir ancorar o acorde no meio da palavra
 * (item 182) sem perder compatibilidade com o caso simples de 1 acorde só
 * no começo (continua usando `chord`/`text` direto, sem `pieces`). */
function parseWord(word: string): LyricToken {
  if (!word.includes('[')) return { text: word }

  const singleLeading = /^\[([^\]]+)\]([^[]*)$/.exec(word)
  if (singleLeading) return { chord: singleLeading[1], text: singleLeading[2] }

  const pieces: LyricToken['pieces'] = []
  let plainText = ''
  const leading = /^[^[]+/.exec(word)
  if (leading) {
    pieces.push({ text: leading[0] })
    plainText += leading[0]
  }
  const regex = /\[([^\]]*)\]([^[]*)/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(word))) {
    pieces.push({ chord: match[1] || undefined, text: match[2] })
    plainText += match[2]
  }
  return { chord: pieces.find((p) => p.chord)?.chord, text: plainText, pieces }
}

/** Reconstrói o texto em ChordPro a partir das linhas estruturadas (inverso de parseChordPro). */
export function renderChordPro(lines: LyricLine[]): string {
  return lines
    .map((line) => {
      if (line.section !== undefined) return `${SECTION_PREFIX}${line.section}`
      if (line.tokens.length === 0) return ''
      return line.tokens.map(renderWord).join(' ')
    })
    .join('\n')
}

function renderWord(t: LyricToken): string {
  if (t.pieces) return t.pieces.map((p) => (p.chord ? `[${p.chord}]${p.text}` : p.text)).join('')
  return t.chord ? `[${t.chord}]${t.text}` : t.text
}

export function buildChordData(source: string): ChordData {
  return { chordProSource: source, lines: parseChordPro(source) }
}

/** Transpõe todos os acordes do texto ChordPro em `semitones` semitons (item 11). */
export function transposeChordProSource(source: string, semitones: number): string {
  if (semitones === 0) return source
  return source.replace(/\[([^\]]+)\]/g, (_, chord: string) => `[${transposeChord(chord, semitones)}]`)
}

/** Extrai só o texto puro da letra, sem colchetes de cifra (para busca/exibição simples). */
export function stripChords(source: string): string {
  return source.replace(/\[[^\]]+\]/g, '')
}

/** Primeiro acorde encontrado no texto, usado como padrão do Modo Sanfona Visual. */
export function firstChord(source: string): string | undefined {
  const match = /\[([^\]]+)\]/.exec(source)
  return match?.[1]
}

/** Todos os acordes distintos usados na música, na ordem em que aparecem. */
export function uniqueChordsInSong(lines: LyricLine[]): string[] {
  const seen = new Set<string>()
  for (const line of lines) {
    for (const token of line.tokens) {
      if (token.pieces) {
        for (const piece of token.pieces) {
          if (piece.chord) seen.add(piece.chord)
        }
      } else if (token.chord) {
        seen.add(token.chord)
      }
    }
  }
  return Array.from(seen)
}
