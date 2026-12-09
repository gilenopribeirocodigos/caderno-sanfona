import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '@/lib/db'
import { queueSyncChange } from '@/lib/syncQueue'
import {
  parseTagsInput,
  saveChordData,
  restoreSongVersion,
  saveChordVoicing,
  setInitialLyrics,
  transposeSongBySemitones,
  transposeSongToKey,
  updateSongDetails,
} from '@/lib/songsRepo'
import { updateSettings } from '@/lib/settingsRepo'
import { useSettings } from '@/lib/useSettings'
import { lineTextKey, parseChordPro, renderChordPro, uniqueChordsInSong } from '@/utils/chordpro'
import { COMMON_KEYS } from '@/utils/chords'
import { inversionAtRef, withInversionAtRef, type ChordOccurrenceRef } from '@/utils/chordVoicing'
import { getSyllables } from '@/utils/syllables'
import ChordSheet, { type WordRef } from '@/components/ChordSheet'
import ChordPicker from '@/components/ChordPicker'
import SongForm, { songToFormValues, type SongFormValues } from '@/components/SongForm'
import type { LyricLine, LyricToken, Song } from '@/types'

/** Acorde que está valendo pra sílaba `syllableIndex` dessa palavra agora
 * (item 182) — olha `pieces` se já tiver sido customizada, senão trata a
 * sílaba 0 como o `chord` de sempre (comportamento de palavra inteira). */
function chordAtSyllable(token: LyricToken, syllableIndex: number): string | undefined {
  if (token.pieces) return token.pieces[syllableIndex]?.chord
  return syllableIndex === 0 ? token.chord : undefined
}

/** Define o acorde de uma sílaba específica da palavra, criando `pieces`
 * (dividido pelas sílabas reais) só na primeira vez que alguém usa uma
 * sílaba diferente da 0ª — palavras simples continuam usando só `chord`. */
function setChordAtSyllable(
  token: LyricToken,
  syllableIndex: number,
  chord: string | undefined,
  syllableOverrides?: Record<string, string[]>,
): LyricToken {
  if (!token.pieces && syllableIndex === 0) {
    return { text: token.text, chord }
  }
  const syllables = getSyllables(token.text, syllableOverrides)
  const pieces = token.pieces ?? syllables.map((s, i) => ({ text: s, chord: i === 0 ? token.chord : undefined }))
  const newPieces = pieces.map((p, i) => (i === syllableIndex ? { ...p, chord } : p))
  return { text: token.text, pieces: newPieces, chord: newPieces.find((p) => p.chord)?.chord }
}

type SaveState = 'saved' | 'saving' | 'idle'

export default function Editor() {
  const { songId } = useParams<{ songId: string }>()

  if (songId === 'novo') return <SongPicker />
  return <SongEditor songId={songId!} />
}

/** Tela mostrada quando se entra no Editor pelo menu, sem uma música específica. */
function SongPicker() {
  const songs = useLiveQuery(() => db.songs.orderBy('title').toArray(), [])
  return (
    <div className="mx-auto max-w-2xl p-4">
      <h2 className="text-xl font-semibold">Editor</h2>
      <p className="mt-2 text-sm text-slate-500">
        Escolha uma música para editar a cifra{songs && songs.length > 0 ? ` (${songs.length} música${songs.length > 1 ? 's' : ''})` : ''}.
      </p>
      <ul className="mt-4 flex flex-col gap-2">
        {songs?.map((s, i) => (
          <li key={s.id}>
            <Link
              to={`/editor/${s.id}`}
              className="tap-target block rounded-lg bg-surface px-3 py-2 hover:bg-surface-alt"
            >
              <span className="mr-2 text-xs text-slate-400">{i + 1}.</span>
              <span className="font-medium">{s.title}</span>
              <span className="ml-2 text-xs text-slate-500">Tom {s.preferredKey}</span>
            </Link>
          </li>
        ))}
      </ul>
      {songs?.length === 0 && (
        <p className="mt-6 text-center text-sm text-slate-500">
          Nenhuma música ainda.{' '}
          <Link to="/" className="underline">
            Crie uma na Biblioteca
          </Link>
          .
        </p>
      )}
    </div>
  )
}

function SongEditor({ songId }: { songId: string }) {
  const song = useLiveQuery(() => db.songs.get(songId), [songId])
  const savedVersions = useLiveQuery(() => db.songVersions.where('songId').equals(songId).reverse().sortBy('createdAt'), [songId])
  const settings = useSettings()

  const [lyricsDraft, setLyricsDraft] = useState('')
  const [lines, setLines] = useState<LyricLine[] | null>(null)
  const [picker, setPicker] = useState<{ lineIndex: number; tokenIndex: number; syllableIndex: number } | null>(null)
  /** Quando o acorde escolhido troca um que já existia ali (item 188) —
   * pergunta se é só essa ocorrência ou todas as iguais na música. */
  const [pendingReplace, setPendingReplace] = useState<{ oldChord: string; newChord: string } | null>(null)
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [rawMode, setRawMode] = useState(false)
  const [rawDraft, setRawDraft] = useState('')
  const [tab, setTab] = useState<'cifra' | 'dados'>('cifra')
  const [dadosSaved, setDadosSaved] = useState(false)
  const [showChordHelp, setShowChordHelp] = useState(() => localStorage.getItem('editorChordHelpDismissed') !== '1')
  // Começa sempre bloqueado (item 186) — evita alterar a letra/cifra sem
  // querer só de tocar na tela; precisa habilitar de propósito a cada
  // visita pra poder editar.
  const [editingEnabled, setEditingEnabled] = useState(false)
  const saveTimeout = useRef<ReturnType<typeof setTimeout>>()
  const lastLoadedSource = useRef<string | undefined>(undefined)

  // Sincroniza o estado local de edição sempre que a letra/cifra mudar no
  // banco (letra inicial salva, ou uma alteração vinda de outra aba) — mas
  // não quando o valor já é o que acabamos de salvar nós mesmos, nem
  // enquanto tiver uma edição local ainda não salva (senão uma sincronização
  // em segundo plano, que roda a cada 20s, podia chegar bem no meio dos
  // 400ms de espera do commitLines e apagar o último acorde escolhido).
  useEffect(() => {
    if (!song) return
    if (saveTimeout.current) return
    if (song.chordData.chordProSource === lastLoadedSource.current) return
    lastLoadedSource.current = song.chordData.chordProSource
    setLines(song.chordData.lines.length > 0 ? song.chordData.lines : parseChordPro(song.lyrics))
  }, [song])

  if (!song) {
    return <div className="mx-auto max-w-2xl p-4 text-sm text-slate-500">Carregando...</div>
  }

  function commitLines(newLines: LyricLine[]) {
    setLines(newLines)
    setSaveState('saving')
    // Marca como "pendente" já de cara (não só depois do debounce) — assim
    // uma sincronização que caia bem nesse meio tempo não sobrescreve essa
    // música com a versão antiga vinda da nuvem.
    queueSyncChange('songs', song!.id)
    if (saveTimeout.current) clearTimeout(saveTimeout.current)
    saveTimeout.current = setTimeout(async () => {
      saveTimeout.current = undefined
      const source = renderChordPro(newLines)
      lastLoadedSource.current = source
      await saveChordData(song!.id, { chordProSource: source, lines: newLines })
      setSaveState('saved')
    }, 400)
  }

  function handleWordClick(lineIndex: number, tokenIndex: number) {
    setPicker({ lineIndex, tokenIndex, syllableIndex: 0 })
  }

  function handleChordSelect(chord: string) {
    if (!picker || !lines) return
    const activeToken = lines[picker.lineIndex].tokens[picker.tokenIndex]
    const existing = chordAtSyllable(activeToken, picker.syllableIndex)
    if (existing && existing !== chord) {
      setPendingReplace({ oldChord: existing, newChord: chord })
      return
    }
    applyChordToOccurrence(chord)
  }

  /** Troca o acorde só nessa ocorrência (palavra/sílaba) específica. */
  function applyChordToOccurrence(chord: string | undefined) {
    if (!picker || !lines) return
    const newLines = lines.map((line, li) => {
      if (li !== picker.lineIndex) return line
      const tokens = line.tokens.map((t, ti) =>
        ti === picker.tokenIndex ? setChordAtSyllable(t, picker.syllableIndex, chord, settings.syllableOverrides) : t,
      )
      return { ...line, tokens }
    })
    commitLines(newLines)
    setPicker(null)
    setPendingReplace(null)
  }

  /** Troca TODA ocorrência de `oldChord` pra `newChord`, na música inteira. */
  function applyChordToAllOccurrences(oldChord: string, newChord: string) {
    if (!lines) return
    if (!window.confirm(`Trocar TODAS as ocorrências de "${oldChord}" por "${newChord}" nesta música? Essa ação não tem como desfazer.`)) {
      return
    }
    const newLines = lines.map((line) => ({
      ...line,
      tokens: line.tokens.map((t) => {
        if (t.pieces) {
          const pieces = t.pieces.map((p) => (p.chord === oldChord ? { ...p, chord: newChord } : p))
          return { ...t, pieces, chord: pieces.find((p) => p.chord)?.chord }
        }
        return t.chord === oldChord ? { ...t, chord: newChord } : t
      }),
    }))
    commitLines(newLines)
    setPicker(null)
    setPendingReplace(null)
  }

  function handleChordRemove() {
    applyChordToOccurrence(undefined)
  }

  /** Corrige a divisão silábica de uma palavra (item 191) — a correção vale
   * pra essa palavra em qualquer música daqui pra frente. Se a palavra atual
   * já tinha acordes por sílaba com a divisão antiga, eles ficariam em
   * posições erradas, então junta tudo de novo num acorde só (sílaba 0). */
  function handleFixSyllables(word: string, newSyllables: string[]) {
    void updateSettings({
      syllableOverrides: { ...(settings.syllableOverrides ?? {}), [word.toLowerCase()]: newSyllables },
    })
    if (!lines || !picker) return
    const token = lines[picker.lineIndex].tokens[picker.tokenIndex]
    if (!token.pieces) return
    const mainChord = token.pieces.find((p) => p.chord)?.chord
    const newLines = lines.map((line, li) =>
      li !== picker.lineIndex
        ? line
        : { ...line, tokens: line.tokens.map((t, ti) => (ti !== picker.tokenIndex ? t : { text: t.text, chord: mainChord })) },
    )
    commitLines(newLines)
    setPicker({ ...picker, syllableIndex: 0 })
  }

  /** Copia a cifra de uma linha pra toda outra linha com o texto idêntico que
   * ainda não tem cifra nenhuma (item 190) — mesmas posições de palavra e
   * sílaba, já que o texto igual garante a mesma estrutura de tokens. */
  function handleCopyToMatchingLines(sourceLineIndex: number) {
    if (!lines) return
    const sourceLine = lines[sourceLineIndex]
    const sourceKey = lineTextKey(sourceLine)
    let changed = false
    const newLines = lines.map((line, li) => {
      if (li === sourceLineIndex || line.section !== undefined || line.tokens.length === 0) return line
      if (lineTextKey(line) !== sourceKey) return line
      const hasChord = line.tokens.some((t) => t.chord || t.pieces?.some((p) => p.chord))
      if (hasChord) return line
      changed = true
      return { ...line, tokens: sourceLine.tokens.map((t) => ({ ...t, pieces: t.pieces?.map((p) => ({ ...p })) })) }
    })
    if (changed) commitLines(newLines)
  }

  /** Arrastar um acorde para outra palavra troca os dois (item 171: "arrastado horizontalmente"). */
  function handleChordMove(from: WordRef, to: WordRef) {
    if (!lines) return
    if (from.lineIndex === to.lineIndex && from.tokenIndex === to.tokenIndex) return
    const newLines = lines.map((line) => ({ ...line, tokens: line.tokens.map((t) => ({ ...t })) }))
    const fromToken = newLines[from.lineIndex].tokens[from.tokenIndex]
    const toToken = newLines[to.lineIndex].tokens[to.tokenIndex]
    // Palavra com acorde em sílaba específica (item 182) não participa do
    // arrastar — trocaria só o acorde "principal" sem refletir na tela.
    if (fromToken.pieces || toToken.pieces) return
    const fromChord = fromToken.chord
    fromToken.chord = toToken.chord
    toToken.chord = fromChord
    commitLines(newLines)
  }

  /** MAIÚSCULAS ou Primeira Maiúscula em todas as palavras da letra (item 172). */
  function applyTextCase(mode: 'upper' | 'title') {
    if (!lines) return
    const transform = (text: string) =>
      mode === 'upper' ? text.toUpperCase() : text.charAt(0).toUpperCase() + text.slice(1).toLowerCase()
    const newLines = lines.map((line) => ({
      ...line,
      tokens: line.tokens.map((t) => ({ ...t, text: transform(t.text) })),
    }))
    commitLines(newLines)
  }

  function addSection() {
    const name = window.prompt('Nome da seção (ex: Refrão, Verso, Ponte):')
    if (!name || !lines) return
    commitLines([...lines, { section: name, tokens: [] }])
  }

  function openRawMode() {
    if (!lines) return
    setRawDraft(renderChordPro(lines))
    setRawMode(true)
  }

  function saveRawMode() {
    commitLines(parseChordPro(rawDraft))
    setRawMode(false)
  }

  async function handleSaveInitialLyrics(e: React.FormEvent) {
    e.preventDefault()
    if (!lyricsDraft.trim()) return
    await setInitialLyrics(song!.id, lyricsDraft)
  }

  async function handleSaveDados(values: SongFormValues) {
    await updateSongDetails(song!.id, {
      title: values.title,
      artist: values.artist,
      originalKey: values.originalKey,
      rhythm: values.rhythm,
      difficulty: values.difficulty || undefined,
      tags: parseTagsInput(values.tagsText),
      notes: values.notes,
      videoUrl: values.videoUrl,
      karaokeUrl: values.karaokeUrl,
    })
    setDadosSaved(true)
    setTimeout(() => setDadosSaved(false), 1500)
  }

  const activeToken = picker && lines ? lines[picker.lineIndex].tokens[picker.tokenIndex] : undefined

  return (
    <div className="mx-auto max-w-3xl p-4 pb-24">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold">{song.title}</h2>
          <p className="text-xs text-slate-500">{song.artist}</p>
        </div>
        <SaveIndicator state={saveState} />
      </div>

      <button
        className={`tap-target mt-3 w-full rounded-lg border px-3 py-2 text-left text-sm font-medium ${
          editingEnabled
            ? 'border-[var(--color-gold)] bg-[color-mix(in_srgb,var(--color-gold)_12%,transparent)] text-slate-900 dark:text-slate-100'
            : 'border-slate-300 text-slate-500 dark:border-slate-700'
        }`}
        onClick={() => setEditingEnabled((v) => !v)}
      >
        {editingEnabled
          ? '🔓 Edição habilitada — toque para voltar ao normal (bloqueado)'
          : '🔒 Normal (bloqueado) — toque para habilitar edição'}
      </button>

      {(savedVersions?.length ?? 0) > 0 && (
        <details className="mt-3 rounded-lg bg-surface px-3 py-2">
          <summary className="tap-target cursor-pointer text-sm font-medium">Versões salvas ({savedVersions!.length})</summary>
          <ul className="mt-2 flex flex-col gap-2">
            {savedVersions!.map((version) => (
              <li key={version.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2 text-xs dark:border-slate-700">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{version.name}</span>
                  <span className="text-slate-500">Tom {version.key} · {new Date(version.createdAt).toLocaleString('pt-BR')}</span>
                </span>
                {editingEnabled && (
                  <button
                    className="tap-target rounded-md border border-slate-300 px-2 py-1.5 dark:border-slate-700"
                    onClick={async () => {
                      if (window.confirm('Restaurar esta versão? A versão atual também será salva no histórico.')) {
                        await restoreSongVersion(songId, version.id)
                      }
                    }}
                  >Restaurar</button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="mt-3 flex gap-2 border-b border-slate-200 dark:border-slate-800">
        <button
          className={`tap-target px-3 py-2 text-sm font-medium ${
            tab === 'cifra'
              ? 'border-b-2 border-slate-900 dark:border-slate-100'
              : 'text-slate-500'
          }`}
          onClick={() => setTab('cifra')}
        >
          Letra e Cifra
        </button>
        <button
          className={`tap-target px-3 py-2 text-sm font-medium ${
            tab === 'dados'
              ? 'border-b-2 border-slate-900 dark:border-slate-100'
              : 'text-slate-500'
          }`}
          onClick={() => setTab('dados')}
        >
          Dados
        </button>
      </div>

      {tab === 'dados' ? (
        <div className="mt-4">
          {editingEnabled ? (
            <SongForm
              initial={songToFormValues(song)}
              submitLabel={dadosSaved ? 'Salvo ✓' : 'Salvar dados'}
              onSubmit={handleSaveDados}
            />
          ) : (
            <dl className="flex flex-col gap-2 rounded-lg bg-surface p-3 text-sm">
              <div><dt className="text-xs text-slate-400">Título</dt><dd>{song.title}</dd></div>
              <div><dt className="text-xs text-slate-400">Artista</dt><dd>{song.artist || '—'}</dd></div>
              <div><dt className="text-xs text-slate-400">Tom</dt><dd>{song.originalKey}</dd></div>
              <div><dt className="text-xs text-slate-400">Ritmo</dt><dd>{song.rhythm || '—'}</dd></div>
              <div><dt className="text-xs text-slate-400">Dificuldade</dt><dd>{song.difficulty || '—'}</dd></div>
              <div><dt className="text-xs text-slate-400">Tags</dt><dd>{song.tags.join(', ') || '—'}</dd></div>
              <div><dt className="text-xs text-slate-400">Observações</dt><dd>{song.notes || '—'}</dd></div>
              <p className="text-xs text-slate-400">Toque em "Habilitar edição" acima pra alterar.</p>
            </dl>
          )}
        </div>
      ) : song.lyrics.trim() === '' ? (
        <form onSubmit={handleSaveInitialLyrics} className="mt-4 flex flex-col gap-2">
          <p className="text-sm text-slate-500">
            Cole ou digite a letra da música. Depois é só tocar em cada
            palavra para adicionar a cifra.
          </p>
          <textarea
            className="min-h-48 rounded-md border border-slate-300 p-3 text-sm dark:border-slate-700 dark:bg-slate-800"
            placeholder="Cole a letra aqui..."
            value={lyricsDraft}
            onChange={(e) => setLyricsDraft(e.target.value)}
          />
          <button
            type="submit"
            className="tap-target rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white dark:bg-slate-100 dark:text-slate-900"
          >
            Salvar letra e começar a adicionar cifras
          </button>
        </form>
      ) : (
        <>
          <TransposeBar song={song} editable={editingEnabled} />

          {!rawMode ? (
            <>
              <div className="mt-4 rounded-lg bg-surface p-4">
                {editingEnabled && showChordHelp && (
                  <div role="note" className="mb-3 flex items-start justify-between gap-3 rounded-md bg-surface-alt px-3 py-2 text-xs text-slate-600 dark:text-slate-300">
                    <p>Toque em uma palavra para adicionar ou alterar a cifra. Para mover uma cifra, arraste-a até outra palavra.</p>
                    <button className="shrink-0 underline" onClick={() => { localStorage.setItem('editorChordHelpDismissed', '1'); setShowChordHelp(false) }}>Entendi</button>
                  </div>
                )}
                {lines && (
                  <ChordSheet
                    lines={lines}
                    notation={settings.notation}
                    fontSize={settings.fontSize}
                    chordSize={settings.chordSize}
                    onWordClick={editingEnabled ? handleWordClick : undefined}
                    onChordMove={editingEnabled ? handleChordMove : undefined}
                    onCopyToMatching={editingEnabled ? handleCopyToMatchingLines : undefined}
                  />
                )}
              </div>

              {editingEnabled && (
                <div className="mt-3 flex flex-col gap-3">
                  <div>
                    <p className="mb-1 text-xs font-medium text-slate-400">Estrutura da letra</p>
                    <button
                      className="tap-target rounded-md border border-slate-300 px-3 py-2 text-sm dark:border-slate-700"
                      onClick={addSection}
                    >
                      + Seção (Refrão, Verso...)
                    </button>
                    <p className="mt-1 text-xs text-slate-500">Marca um trecho com um título (ex: "Refrão"), só pra organizar — não entra na cifra.</p>
                  </div>
                  <div>
                    <p className="mb-1 text-xs font-medium text-slate-400">Edição avançada</p>
                    <button
                      className="tap-target rounded-md border border-slate-300 px-3 py-2 text-sm dark:border-slate-700"
                      onClick={openRawMode}
                    >
                      Modo texto (ChordPro)
                    </button>
                    <p className="mt-1 text-xs text-slate-500">Edita a letra e os acordes digitando direto, em vez de tocar palavra por palavra.</p>
                  </div>
                  <div>
                    <p className="mb-1 text-xs font-medium text-slate-400">Formatar a letra toda</p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        className="tap-target rounded-md border border-slate-300 px-3 py-2 text-sm dark:border-slate-700"
                        onClick={() => applyTextCase('upper')}
                      >
                        MAIÚSCULAS
                      </button>
                      <button
                        className="tap-target rounded-md border border-slate-300 px-3 py-2 text-sm dark:border-slate-700"
                        onClick={() => applyTextCase('title')}
                      >
                        Primeira Maiúscula
                      </button>
                    </div>
                    <p className="mt-1 text-xs text-slate-500">Deixa todas as palavras em CAIXA ALTA, ou só a primeira letra de cada uma maiúscula.</p>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="mt-4 flex flex-col gap-2">
              <p className="text-xs text-slate-500">
                Edite diretamente no formato ChordPro. Coloque o acorde entre
                colchetes na posição exata, mesmo no meio de uma palavra:{' '}
                <code>[C]pala[G]vra</code>. Linhas começando com <code>## </code> viram seções.
              </p>
              <textarea
                className="min-h-64 rounded-md border border-slate-300 p-3 font-mono text-sm dark:border-slate-700 dark:bg-slate-800"
                value={rawDraft}
                onChange={(e) => setRawDraft(e.target.value)}
              />
              <div className="flex gap-2">
                <button
                  className="tap-target rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white dark:bg-slate-100 dark:text-slate-900"
                  onClick={saveRawMode}
                >
                  Salvar
                </button>
                <button
                  className="tap-target rounded-md border border-slate-300 px-3 py-2 text-sm dark:border-slate-700"
                  onClick={() => setRawMode(false)}
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {picker && activeToken && lines && (() => {
        const chord = chordAtSyllable(activeToken, picker.syllableIndex)
        const ref: ChordOccurrenceRef = {
          lineIndex: picker.lineIndex,
          tokenIndex: picker.tokenIndex,
          pieceIndex: activeToken.pieces ? picker.syllableIndex : undefined,
        }
        const occurrenceInversion = inversionAtRef(lines, ref)
        return (
          <ChordPicker
            title={`Acorde em "${activeToken.text || '(instrumental)'}"`}
            currentKey={song.preferredKey}
            notation={settings.notation}
            currentChord={chord}
            syllables={getSyllables(activeToken.text, settings.syllableOverrides)}
            activeSyllable={picker.syllableIndex}
            onSyllableChange={(syllableIndex) => setPicker({ ...picker, syllableIndex })}
            onFixSyllables={(newSyllables) => handleFixSyllables(activeToken.text, newSyllables)}
            usedChords={uniqueChordsInSong(lines)}
            onSelect={handleChordSelect}
            onRemove={chord ? handleChordRemove : undefined}
            onClose={() => setPicker(null)}
            accordionType={settings.accordionType}
            voicingSavedInversion={occurrenceInversion ?? (chord ? song.chordVoicings?.[chord] : undefined)}
            voicingHasOverride={occurrenceInversion !== undefined}
            onSaveVoicingAll={(inversion) => {
              if (chord) saveChordVoicing(song, chord, inversion)
              if (occurrenceInversion !== undefined) commitLines(withInversionAtRef(lines, ref, undefined))
            }}
            onSaveVoicingThis={(inversion) => commitLines(withInversionAtRef(lines, ref, inversion))}
          />
        )
      })()}

      {pendingReplace && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
          onClick={() => setPendingReplace(null)}
        >
          <div className="w-full max-w-sm rounded-xl bg-surface p-4" onClick={(e) => e.stopPropagation()}>
            <p className="text-sm">
              Essa palavra já tinha o acorde <strong>{pendingReplace.oldChord}</strong>. Trocar para{' '}
              <strong>{pendingReplace.newChord}</strong>:
            </p>
            <div className="mt-3 flex flex-col gap-2">
              <button
                className="tap-target rounded-md border border-slate-300 px-3 py-2 text-sm dark:border-slate-700"
                onClick={() => applyChordToOccurrence(pendingReplace.newChord)}
              >
                Alterar só essa
              </button>
              <button
                className="tap-target rounded-md border border-red-300 px-3 py-2 text-sm text-red-500"
                onClick={() => applyChordToAllOccurrences(pendingReplace.oldChord, pendingReplace.newChord)}
              >
                Alterar todas nesta música
              </button>
              <button
                className="tap-target rounded-md px-3 py-2 text-sm text-slate-500"
                onClick={() => setPendingReplace(null)}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function SaveIndicator({ state }: { state: SaveState }) {
  if (state === 'idle') return null
  return <span className="text-xs text-slate-400">{state === 'saving' ? 'Salvando...' : 'Salvo ✓'}</span>
}

function TransposeBar({ song, editable }: { song: Song; editable: boolean }) {
  return (
    <div className="mt-3 flex items-center gap-2 rounded-lg bg-surface p-2">
      {editable && (
        <button
          className="tap-target rounded-md border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700"
          onClick={() => transposeSongBySemitones(song, -1)}
        >
          -1
        </button>
      )}
      <span className="flex-1 text-center text-sm">
        Tom: <strong>{song.preferredKey}</strong>
        {song.originalKey !== song.preferredKey && (
          <span className="text-xs text-slate-400"> (original {song.originalKey})</span>
        )}
      </span>
      {editable && (
        <>
          <button
            className="tap-target rounded-md border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700"
            onClick={() => transposeSongBySemitones(song, 1)}
          >
            +1
          </button>
          <select
            className="tap-target rounded-md border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
            value={song.preferredKey}
            onChange={(e) => transposeSongToKey(song, e.target.value)}
          >
            {COMMON_KEYS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </>
      )}
    </div>
  )
}
