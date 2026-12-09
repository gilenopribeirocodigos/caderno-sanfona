import { useState } from 'react'
import type { AccordionType, ChordNotation } from '@/types'
import {
  COMMON_CHORD_QUALITIES,
  COMMON_ROOTS,
  formatChordForDisplay,
  quickPaletteForKey,
} from '@/utils/chords'
import ChordCard from './ChordCard'

interface ChordPickerProps {
  title: string
  currentKey: string
  notation: ChordNotation
  currentChord?: string
  /** Sílabas da palavra atual (item 182) — mostra uma fileira de chips pra
   * escolher em qual sílaba ancorar o acorde, quando a palavra tem mais de
   * uma. Ignorado em palavras monossílabas. */
  syllables?: string[]
  activeSyllable?: number
  onSyllableChange?: (syllableIndex: number) => void
  /** Presente = permite corrigir a divisão silábica errada (item 191); a
   * correção é lembrada pra essa palavra em qualquer música. */
  onFixSyllables?: (syllables: string[]) => void
  /** Acordes já usados nesta música (item 184) — mostra um atalho pra
   * reaproveitar sem precisar abrir "Todos os acordes" de novo. */
  usedChords?: string[]
  onSelect: (chord: string) => void
  onRemove?: () => void
  onClose: () => void
  /** Presentes = mostra o teclado "onde apertar" do acorde atual, com
   * opção de ajustar e salvar a inversão (item 187), direto no Editor. */
  accordionType?: AccordionType
  voicingSavedInversion?: number
  voicingHasOverride?: boolean
  onSaveVoicingAll?: (inversion: number) => void
  onSaveVoicingThis?: (inversion: number) => void
}

/**
 * Seletor de acordes (item 8-10): mostra primeiro a paleta rápida da
 * tonalidade atual (graus I, ii, iii, IV, V, vi), com opção de expandir
 * para todos os acordes. Aparece como painel inferior, mais confiável
 * para toque em celular do que um popover flutuante.
 */
export default function ChordPicker({
  title,
  currentKey,
  notation,
  currentChord,
  syllables,
  activeSyllable = 0,
  onSyllableChange,
  onFixSyllables,
  usedChords = [],
  onSelect,
  onRemove,
  onClose,
  accordionType,
  voicingSavedInversion,
  voicingHasOverride,
  onSaveVoicingAll,
  onSaveVoicingThis,
}: ChordPickerProps) {
  const [showAll, setShowAll] = useState(false)
  const [editingSplit, setEditingSplit] = useState(false)
  const [splitDraft, setSplitDraft] = useState('')
  const [splitError, setSplitError] = useState('')
  const quickChords = quickPaletteForKey(currentKey)

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40" onClick={onClose}>
      <div
        className="safe-bottom w-full max-w-2xl rounded-t-2xl bg-surface p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-medium text-slate-500">{title}</h3>
          <button className="tap-target text-sm text-slate-500" onClick={onClose}>
            Fechar
          </button>
        </div>

        {currentChord && accordionType && (
          <div className="mb-3 rounded-lg bg-surface-alt p-2">
            <ChordCard
              chord={currentChord}
              accordionType={accordionType}
              notation={notation}
              savedInversion={voicingSavedInversion}
              hasOccurrenceOverride={voicingHasOverride}
              onSaveAll={onSaveVoicingAll}
              onSaveThis={onSaveVoicingThis}
            />
          </div>
        )}

        {syllables && syllables.length > 1 && onSyllableChange && (
          <div className="mb-3 flex flex-wrap gap-1.5">
            {syllables.map((syl, i) => (
              <button
                key={i}
                className={`tap-target rounded-md border px-2.5 py-1 text-sm font-medium ${
                  i === activeSyllable
                    ? 'border-[var(--color-gold)] bg-[var(--color-gold)] text-slate-900'
                    : 'border-slate-300 dark:border-slate-700'
                }`}
                onClick={() => onSyllableChange(i)}
              >
                {syl}
              </button>
            ))}
          </div>
        )}

        {syllables && syllables.length > 1 && onFixSyllables && (
          <div className="mb-3">
            {!editingSplit ? (
              <button
                className="tap-target text-xs text-slate-400 underline"
                onClick={() => {
                  setSplitDraft(syllables.join('-'))
                  setSplitError('')
                  setEditingSplit(true)
                }}
              >
                Divisão errada? Corrigir
              </button>
            ) : (
              <div className="flex flex-col gap-1.5 rounded-md bg-surface-alt p-2">
                <p className="text-xs text-slate-500">Separe as sílabas com hífen:</p>
                <input
                  className="tap-target rounded-md border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
                  value={splitDraft}
                  onChange={(e) => setSplitDraft(e.target.value)}
                  autoFocus
                />
                {splitError && <p className="text-xs text-red-500">{splitError}</p>}
                <div className="flex gap-2">
                  <button
                    className="tap-target rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white dark:bg-slate-100 dark:text-slate-900"
                    onClick={() => {
                      const parts = splitDraft.split('-').map((s) => s.trim()).filter(Boolean)
                      const original = syllables.join('')
                      if (parts.length < 2 || parts.join('') !== original) {
                        setSplitError(`Precisa resultar exatamente em "${original}", só mudando onde entram os hífens.`)
                        return
                      }
                      onFixSyllables(parts)
                      setEditingSplit(false)
                    }}
                  >
                    Salvar divisão
                  </button>
                  <button
                    className="tap-target rounded-md border border-slate-300 px-3 py-1.5 text-xs dark:border-slate-700"
                    onClick={() => setEditingSplit(false)}
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {usedChords.length > 0 && (
          <div className="mb-3">
            <p className="mb-1.5 text-xs text-slate-400">Usados nesta música</p>
            <div className="flex flex-wrap gap-1.5">
              {usedChords.map((chord) => (
                <button
                  key={chord}
                  className={`tap-target rounded-md border px-2.5 py-1.5 text-sm font-medium ${
                    chord === currentChord
                      ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900'
                      : 'border-slate-300 dark:border-slate-700'
                  }`}
                  onClick={() => onSelect(chord)}
                >
                  {formatChordForDisplay(chord, notation)}
                </button>
              ))}
            </div>
          </div>
        )}

        {!showAll ? (
          <>
            <p className="mb-2 text-xs text-slate-400">Acordes prováveis do tom {currentKey}</p>
            <div className="grid grid-cols-3 gap-2">
              {quickChords.map(({ label, chord }) => (
                <button
                  key={chord}
                  className={`tap-target rounded-lg border px-2 py-3 text-sm font-medium ${
                    chord === currentChord
                      ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900'
                      : 'border-slate-300 dark:border-slate-700'
                  }`}
                  onClick={() => onSelect(chord)}
                >
                  <span className="block text-xs text-slate-400">{label}</span>
                  {formatChordForDisplay(chord, notation)}
                </button>
              ))}
            </div>
            <button
              className="tap-target mt-3 w-full rounded-lg border border-slate-300 py-2 text-sm dark:border-slate-700"
              onClick={() => setShowAll(true)}
            >
              Todos os acordes
            </button>
          </>
        ) : (
          <>
            <p className="mb-2 text-xs text-slate-400">Todos os acordes</p>
            <div className="max-h-80 overflow-y-auto">
              {COMMON_ROOTS.map((root) => (
                <div key={root} className="mb-2 flex flex-wrap gap-1.5">
                  {COMMON_CHORD_QUALITIES.map((quality) => {
                    const chord = `${root}${quality}`
                    return (
                      <button
                        key={chord}
                        className={`tap-target rounded-md border px-2 py-1.5 text-xs font-medium ${
                          chord === currentChord
                            ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900'
                            : 'border-slate-300 dark:border-slate-700'
                        }`}
                        onClick={() => onSelect(chord)}
                      >
                        {formatChordForDisplay(chord, notation)}
                      </button>
                    )
                  })}
                </div>
              ))}
            </div>
            <button
              className="tap-target mt-2 w-full rounded-lg border border-slate-300 py-2 text-sm dark:border-slate-700"
              onClick={() => setShowAll(false)}
            >
              Voltar à paleta rápida
            </button>
          </>
        )}

        {currentChord && onRemove && (
          <button
            className="tap-target mt-3 w-full rounded-lg border border-red-300 py-2 text-sm text-red-500"
            onClick={onRemove}
          >
            Remover acorde
          </button>
        )}
      </div>
    </div>
  )
}
