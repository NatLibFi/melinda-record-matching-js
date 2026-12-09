// SetVolumeLevel
//
// Detects set vs volume vs component granularity from MARC record signals.
// Forces -1.0 (fail) when a clear mismatch is detected.

const CONF = {none: 0, low: 1, medium: 2, high: 3}

export default () => ({
  name: 'SetVolumeLevel',
  extract: ({record}) => {
    const v = {set: 0, volume: 0, component: 0}
    let vn = null, ty = null

    // Source 1: 020$q (w:3)
    const r1 = s1(record.get('020'))
    v.set += r1.s; v.volume += r1.v; v.component += r1.c
    if (r1.vn !== null) vn = r1.vn

    // Source 2: 245 (w:2)
    const r2 = s2(record.get('245'))
    v.set += r2.s; v.volume += r2.v; v.component += r2.c
    if (r2.vn !== null && vn === null) vn = r2.vn
    if (r2.ty !== null) ty = r2.ty

    // Source 3: 300 (w:2)
    const r3 = s3(record.get('300'))
    v.set += r3.s; v.volume += r3.v; v.component += r3.c

    // Source 4: 33x (w:2)
    v.component += s4(record.get('336'), record.get('337'), record.get('338'))
    v.set += s4Set(record.get('337'), record.get('338'))

    // Source 5: 500 (w:1)
    const r5 = s5(record.get('500'))
    v.set += r5.s; v.component += r5.c

    // Source 6: LDR/06 (w:2)
    if (record.leader[6] === 'o' || record.leader[6] === 'p') v.set += 2

    const {type, confidence} = classify(v)
    // Own volume number beats set claim: a record that explicitly identifies
    // its volume number is a volume, even when other signals say set.
    const finalType = (type === 'set' && vn !== null) ? 'volume' : type
    return {type: finalType, confidence, volumeNumber: vn, titleYear: ty, votes: v}
  },

  compare: (a, b) => {
    if (a.type !== 'unknown' && b.type !== 'unknown' && a.type !== b.type) {
      if (CONF[a.confidence] >= 2 || CONF[b.confidence] >= 2) return -1.0
    }
    if (a.type === 'volume' && b.type === 'volume') {
      if (a.volumeNumber !== null && b.volumeNumber !== null && a.volumeNumber !== b.volumeNumber) return -1.0
    }
    if (a.titleYear !== null && b.titleYear !== null && a.titleYear !== b.titleYear) return -1.0
    return 0
  },
})

// ---------------------------------------------------------------------------
// Source 1: 020$q (w:3)
// ---------------------------------------------------------------------------

// Shared volume-keyword grammar. One dot rule: a dot after the keyword is
// optional everywhere. One boundary rule: no letter of any script may precede
// the keyword — JS \b is ASCII-only and never fires next to Cyrillic/ä in V8.
// The per-source keyword inventories remain distinct on purpose.
const volWordForm = (kws) => new RegExp(`(?<!\\p{L})(?:${kws})\\.?\\s*(\\d+)\\b`, 'iu')

const SET_KW = /^(?:kokonaisuus|complete set|hela verket|helhet|koko teoksen isbn|koko teos|set|setti|paketti|paket)\b/iu
const VOL_S1 = volWordForm('osa|vol|volume|os|t|bd|part')
// Number-first form ("2. osa"): same dot/boundary rules, captures the
// number — a volume vote must always come with its volume number.
const VOL_S1_NR = /\b(\d+)\.?\s*osa(?!\p{L})/iu
const COMP_KW = /(?<!\p{L})(?:cd-äänilevy|cd-rom|äänikasetti)\b/iu
const COMP_PAT = /\d+\s*(?:cd-äänilevyä|kasettia)/iu

function s1(fields) {
  const qs = []
  let setLine = false, plainLine = false
  for (const f of fields) {
    const fqs = f.subfields.filter(sf => sf.code === 'q').map(sf => sf.value)
    qs.push(...fqs)
    if (fqs.some(q => SET_KW.test(q))) setLine = true
    else if (f.subfields.some(sf => sf.code === 'a')) plainLine = true
  }
  let hs = false, hv = false, hc = false, vn = null
  const distinctVn = new Set()
  for (const q of qs) {
    if (SET_KW.test(q)) hs = true
    const m = q.match(VOL_S1)
    if (m) {
      hv = true
      vn = +m[1]
      distinctVn.add(vn)
    } else {
      const m2 = q.match(VOL_S1_NR)
      if (m2) {
        hv = true
        vn = +m2[1]
        distinctVn.add(vn)
      }
    }
    if (COMP_KW.test(q) || COMP_PAT.test(q)) hc = true
  }
  // Q4 dual-ISBN rule: a set-qualifier ISBN together with at least one other
  // non-set-qualifier ISBN ⇒ the record is a volume, never confidently a set.
  // Multi-part exception: if the qualifiers carry ≥2 DISTINCT volume/part
  // numbers (e.g. "osa 1" + "osa 2"), the record is a complete work, not a
  // single volume — treat it exactly like the set-qualifier-only case (set
  // vote, vn null). The distinct-count test reuses the same extraction as vn
  // (VOL_S1 / VOL_S1_NR match), so it stays consistent with the volume number.
  // Single-part (0–1 distinct number) keeps the volume vote and preserves the
  // qualifier scan's volumeNumber (and component votes) so downstream
  // volume-number comparison still has its source; the volume vote is
  // max(3, scan vote) — conservative, since the scan alone can at most produce 3.
  if (setLine && plainLine) {
    if (distinctVn.size >= 2) return {s: 3, v: 0, c: 0, vn: null}
    const v = (hv ? 3 : 0)
    const c = (hc ? 3 : 0)
    return {s: 0, v: Math.max(3, v), c, vn}
  }
  if (hs) return {s: 3, v: 0, c: 0, vn: null}
  if (hv) return {s: 0, v: 3, c: 0, vn}
  if (hc) return {s: 0, v: 0, c: 3, vn: null}
  return {s: 0, v: 0, c: 0, vn: null}
}

// ---------------------------------------------------------------------------
// Source 2: 245 (w:2)
// ---------------------------------------------------------------------------

const VOL_KW = volWordForm('vol|volume|osa|band|part|book|tom|том')
const BRANGE = /^\s*\[\d+\s*[-–—]\s*\d+\]/
const NRANGE = /\d+\s*[-–—]\s*\d+/
const BBARE = /^\s*\[(\d+)\]\s*[,\/]?/
const BVOL_BR = /\[(?:vol\.?|volume|osa|band|part|book)\s*(\d+)\]/i
const BARE_N = /^\s*(\d+)\s*[,\.\/]?$/
// 245$b bare-number volume tail: the value ENDS with a ': N /' or 'N /' tail
// (e.g. 'ready reference : 12 /'). The colon-or-start anchor plus the
// trailing slash keep free text that merely contains digits from firing.
const B_BARE_TAIL = /(?:^|\s:\s*)(\d+)\s*\/\s*$/
const YEAR_RE = /\b(1\d{3}|2\d{3})\b/
const ALPHA_P = /\[\s*[A-ZÄÖÅ][A-Za-zäöå]*\s*[-–—]\s*[A-ZÄÖÅ][A-Za-zäöå]*\s*\]/u
const BARE_BR_AB = /\[(\d+)\]/

function s2(fields) {
  let s = 0, v = 0, c = 0, vn = null, ty = null
  for (const f of fields) {
    for (const sf of f.subfields || []) {
      const {code, value = ''} = sf
      if (code === 'n') {
        const t = value.trim()
        if (BRANGE.test(t)) { s += 2; continue }
        if (NRANGE.test(t)) { s += 2; continue }
        let m = t.match(BBARE)
        if (m) { v += 2; if (vn === null) vn = +m[1]; continue }
        m = t.match(BVOL_BR)
        if (m) { v += 2; if (vn === null) vn = +m[1]; continue }
        m = t.match(VOL_KW)
        if (m) { v += 2; if (vn === null) vn = +m[1]; continue }
        m = t.match(BARE_N)
        if (m) { v += 2; if (vn === null) vn = +m[1]; continue }
      }
      if (code === 'p' && ALPHA_P.test(value)) v += 2
      if (code === 'a' || code === 'b') {
        const m = value.match(VOL_KW)
        if (m) { v += 2; if (vn === null) vn = +m[1] }
        else {
          const bm = value.match(BARE_BR_AB)
          if (bm) { v += 2; if (vn === null) vn = +bm[1] }
          else if (code === 'b') {
            // Bare-number volume tail in 245$b — same weight (w:2) and same
            // volumeNumber semantics as the other $b volume paths.
            const bt = value.match(B_BARE_TAIL)
            if (bt) { v += 2; if (vn === null) vn = +bt[1] }
          }
        }
        if (code === 'a') {
          // A numeric range in the title (same patterns as 245$n) is a set
          // signal and earns the same set vote; the YEAR_RE vote is skipped
          // for the same value so a range is not double-counted as a year.
          if (BRANGE.test(value) || NRANGE.test(value)) {
            s += 2
          } else {
            // A year found in the title sets titleYear (used as a mismatch veto
            // in compare) and additionally counts as a weak volume vote
            const ym = value.match(YEAR_RE)
            if (ym) { ty = +ym[1]; v += 1 }
          }
        }
      }
    }
  }
  return {s, v, c, vn, ty}
}

// ---------------------------------------------------------------------------
// Source 3: 300 (w:2)
// ---------------------------------------------------------------------------

// JS \b is ASCII-only — it never matches after "ä" in V8; use a
// Unicode-aware letter lookahead, symmetric with the VOL_KW lookbehind.
// 'osaa' (Finnish partitive plural, e.g. '12 osaa') needs its own
// alternative: in 'osaa' a letter follows 'osa', so 'osa' with a word
// boundary never matches it.
const SET_EXT = /\b(\d+)\s*(?:nidettä(?!\p{L})|(?:vol|volumes|osa|osaa)\b)/ui
const CD_EXT = /\b\d+\s*cd-äänilevyä(?!\p{L})/iu
const HR_EXT = /\b\d+\s*h\.\s*$/iu

// A record can carry both a book extent ("3 nidettä") and a CD extent
// ("2 cd-äänilevyä") in 300$a. Both extents vote independently — the book
// extent always earns a set vote and the CD extent always earns a component
// vote, regardless of the order of the subfield values, so the result is
// order-independent.
function s3(fields) {
  let s = 0, c = 0
  const vals = fields.flatMap(f => f.subfields.filter(sf => sf.code === 'a').map(sf => sf.value))
  for (const v of vals) {
    const m = v.match(SET_EXT)
    if (m && +m[1] > 1) s += 2
    if (CD_EXT.test(v)) c += 2
    if (HR_EXT.test(v)) c += 2
  }
  return {s, v: 0, c}
}

// ---------------------------------------------------------------------------
// Source 4: 33x (w:2)
// ---------------------------------------------------------------------------

// All 33x $b codes, all occurrences, trimmed + lowercased (same convention
// as media-type.js / f338.js: key off the controlled $b codes, never the
// language-dependent $a strings).
const bVals = (fields) => fields
  .flatMap(f => f.subfields.filter(sf => sf.code === 'b').map(sf => String(sf.value).trim().toLowerCase()))
  .filter(v => v !== '')

// Code table source (docs-wiki, FI terms + LoC EN labels):
//   marc21/3xx-content-carrier-fields.md
//   marc21/sources/loc-marc-vocabularies-3xx.md
//
// No component vote (book/text signals, checked first — replaces the old
// 'nide' in 338$a / 'teksti' in 336$a string checks):
//   336 $b txt  text                        (teksti)
//   338 $b nc   volume                      (nide)
//
// Component +2 — audio (replaces the old 'äänilevy|äänikasetti|tietolevy'
// in 338$a and 'puhe' in 336$a + 'audio' in 337$a checks):
//   338 $b sd   audio disc                  (äänilevy)
//   338 $b ss   audiocassette               (äänikasetti)
//   338 $b cd   computer disc               (tietolevy)
//   338 $b se   audio cylinder              (äänisylinteri; LoC code, not in the local FI list)
//   336 $b spw  spoken word                 (puhe)  with 337 $b s (audio)
//
// Component +2 — video side (per the audio/video ruling):
//   338 $b vd   videodisc                   (videolevy)
//   338 $b vf   videocassette               (videokasetti)
//   336 $b tdi  two-dimensional moving image    (kaksiulotteinen liikkuva kuva)
//   336 $b tdm  three-dimensional moving image  (kolmiulotteinen liikkuva kuva)
//       with 337 $b v (video)

function s4(f336, f337, f338) {
  const c336 = bVals(f336)
  const m337 = bVals(f337)
  const c338 = bVals(f338)
  // Book/text signal vetoes the component vote (old 'nide'/'teksti' rules)
  if (c336.includes('txt') || c338.includes('nc')) return 0
  // Disc/cassette-type carriers: old äänilevy|äänikasetti|tietolevy rule plus
  // the cylinder (se) and video disc/cassette (vd/vf) side
  if (c338.some(v => v === 'sd' || v === 'ss' || v === 'cd' || v === 'se' || v === 'vd' || v === 'vf')) return 2
  // Spoken word on audio media (old puhe + audio rule)
  if (c336.includes('spw') && m337.includes('s')) return 2
  // Moving image on video media (video side of the same rule)
  if (c336.some(v => v === 'tdi' || v === 'tdm') && m337.includes('v')) return 2
  return 0
}

// 33x-multiplicity set signal (owner-ruled): count the DISTINCT 337$b values
// (all occurrences, trimmed + lowercased via bVals) and the DISTINCT 338$b
// values SEPARATELY. If either count is >= 2, the record describes more than
// one media/carrier type — a set-level signal — and earns a set vote with the
// same weight (w:2) as the other set sources in this file. NEVER count across
// fields: the union of 337$b and 338$b is not combined, so a record with one
// 337$b value and one 338$b value (e.g. 's' + 'sd') earns no vote here.
function s4Set(f337, f338) {
  const n337 = new Set(bVals(f337)).size
  const n338 = new Set(bVals(f338)).size
  return (n337 >= 2 || n338 >= 2) ? 2 : 0
}

// ---------------------------------------------------------------------------
// Source 5: 500 (w:1)
// ---------------------------------------------------------------------------

function s5(fields) {
  let s = 0, c = 0
  const vals = fields.flatMap(f => f.subfields.filter(sf => sf.code === 'a').map(sf => sf.value.toLowerCase()))
  for (const v of vals) {
    if (/koko teos/.test(v)) s += 1
    if (/sisältää\s*\d*\s*cd/i.test(v) || /kirja\s*\+\s*(kasetti|cd)/i.test(v)) s += 1
    if (/liittyy samannimiseen/i.test(v)) c += 1
  }
  return {s, c}
}

// ---------------------------------------------------------------------------
// Source 6: LDR/06 (w:2)
// ---------------------------------------------------------------------------

// LDR/06 record type codes (same read as record-type.js: record.leader[6]):
//   'o' = moniviestin (multi-record message)
//   'p' = Kooste (compilation)
// Both are multi-record set signals — the record is one part of a larger set —
// so each earns a set vote with the same weight (w:2) as the other set
// sources (e.g. the 300 set extent). Any other LDR/06 value earns no vote.

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

function classify(votes) {
  const {set, volume, component} = votes
  const total = set + volume + component
  if (total === 0) return {type: 'unknown', confidence: 'none'}
  let type = 'set', mx = set
  if (volume > mx) { type = 'volume'; mx = volume }
  if (component > mx) { type = 'component'; mx = component }
  const conf = mx >= 3 ? 'high' : mx >= 2 ? 'medium' : 'low'
  return {type, confidence: conf}
}
