/**
 * lib/validasiExcel.js
 * Validasi & normalisasi nilai sel Excel sesuai definisi kolom (tanggal, dropdown/pilihan, angka, wajib).
 * Dipakai saat pratinjau/impor Excel di ColumnMappingScreen & PeriodeTabs, serta penandaan baris di RekapByNama.
 */
import { parseAngka } from './angka.js'

const samaTeks = (a, b) =>
  String(a ?? '').trim().toLowerCase().replace(/\s+/g, ' ') ===
  String(b ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

export function isSingleDateField(field) {
  const label = String(field?.label || '')
  const key = String(field?.field_key || '')
  return /tanggal\s*(mulai|selesai|awal|akhir|lahir)|tgl\.?\s*lahir/i.test(label)
    || /_(mulai|selesai|awal|akhir|lahir)(_|$)/i.test(key)
    || key === 'tanggal_lahir'
}

export function parseStrictIsoDate(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str ?? '').trim())
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null
  return `${m[1]}-${m[2]}-${m[3]}`
}

export function dateObjectToIso(dt) {
  if (!(dt instanceof Date) || Number.isNaN(dt.getTime())) return null
  let y; let m; let d
  if (dt.getUTCHours() === 0 && dt.getUTCMinutes() === 0 && dt.getUTCSeconds() === 0) {
    y = dt.getUTCFullYear()
    m = dt.getUTCMonth() + 1
    d = dt.getUTCDate()
  } else if (dt.getHours() === 0 && dt.getMinutes() === 0 && dt.getSeconds() === 0) {
    y = dt.getFullYear()
    m = dt.getMonth() + 1
    d = dt.getDate()
  } else {
    const shifted = new Date(dt.getTime() + 12 * 3600 * 1000)
    y = shifted.getUTCFullYear()
    m = shifted.getUTCMonth() + 1
    d = shifted.getUTCDate()
  }
  if (y < 1900 || y > 2100) return null
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** Nilai yang aman dipasang pada input type=date; timestamp legacy ditafsirkan sebagai tanggal WIB. */
export function tanggalUntukInput(raw, field) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return ''
  if (raw instanceof Date) return dateObjectToIso(raw) || ''
  const value = String(raw).trim()
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return ''
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(date)
  }
  const parsed = validasiTanggal(value, field)
  return parsed.ok && /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.value || '')) ? parsed.value : ''
}

/** Format tanggal untuk tampilan web/Excel; timestamp ISO dibaca sebagai waktu WIB. */
export function formatTanggalRingkas(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return ''
  const formatIso = iso => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
    if (!m) return null
    return `${m[3]}-${m[2]}-${m[1].slice(-2)}`
  }
  const s = String(raw).trim()
  const isoRange = s.match(/^(\d{4}-\d{2}-\d{2})\s*(?:s\/d|sampai(?:\s+dengan)?)\s*(\d{4}-\d{2}-\d{2})$/i)
  if (isoRange) return `${isoRange[1]} s/d ${isoRange[2]}`
  const isoDate = s.match(/^\d{4}-\d{2}-\d{2}/)?.[0]
  if (isoDate) {
    const time = s.includes('T') ? new Date(s) : null
    const iso = time && !Number.isNaN(time.getTime())
      ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(time)
      : isoDate
    return formatIso(iso) || s
  }
  const range = s.match(/^\s*(\d{1,2})(?:[-/.](\d{1,2}))?(?:[-/.](\d{2,4}))?\s*(?:sampai(?:\s+dengan)?|s\/d|sd|s\.d\.?)\s*(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\s*$/i)
  if (range) {
    const [, d1, m1, y1, d2, m2, y2] = range
    const year = y => !y ? null : (y.length === 2 ? `20${y}` : y)
    const start = `${String(d1).padStart(2,'0')}-${String(m1 || m2).padStart(2,'0')}-${String(year(y1) || year(y2)).slice(-2)}`
    const end = `${String(d2).padStart(2,'0')}-${String(m2).padStart(2,'0')}-${String(year(y2)).slice(-2)}`
    return `${start} sampai dengan ${end}`
  }
  const short = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/)
  if (short) return `${short[1].padStart(2,'0')}-${short[2].padStart(2,'0')}-${String(short[3]).slice(-2)}`
  return s
}

export function validasiTanggal(raw, field) {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return { ok: true, value: null }
  }
  if (raw instanceof Date) {
    const iso = dateObjectToIso(raw)
    if (!iso) return { ok: false, error: 'Tanggal Excel tidak valid (gunakan format YYYY-MM-DD)' }
    return { ok: true, value: iso }
  }
  const s = String(raw).trim()
  const single = parseStrictIsoDate(s)
  if (single) return { ok: true, value: single }

  const parseHumanDate = value => {
    const s = String(value || '').trim().toLowerCase()
    const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s)
    if (m) {
      const year = m[3].length === 2 ? `20${m[3]}` : m[3]
      return parseStrictIsoDate(`${year}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`)
    }
    const months = { januari:'01', jan:'01', februari:'02', feb:'02', maret:'03', mar:'03', april:'04', apr:'04', mei:'05', may:'05', juni:'06', jun:'06', juli:'07', jul:'07', agustus:'08', agu:'08', ags:'08', september:'09', sep:'09', oktober:'10', okt:'10', november:'11', nov:'11', desember:'12', des:'12' }
    const long = /^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/.exec(s)
    if (!long || !months[long[2]]) return null
    return parseStrictIsoDate(`${long[3]}-${months[long[2]]}-${long[1].padStart(2, '0')}`)
  }
  const humanSingle = parseHumanDate(s)
  if (humanSingle) return { ok: true, value: humanSingle }

  const rangeMatch = /^(.+?)\s*(?:sampai(?:\s+dengan)?|s\/d|s\.d\.?|sd|\s-\s)\s*(.+)$/i.exec(s)
    || /^(\d{1,2})\s*[-–]\s*(\d{1,2}\s+[a-z]+\s+\d{4})$/i.exec(s)
  if (rangeMatch) {
    if (isSingleDateField(field)) {
      return { ok: false, error: 'Harus 1 tanggal format YYYY-MM-DD (contoh: 1990-05-12), bukan rentang' }
    }
    let start = parseStrictIsoDate(rangeMatch[1]) || parseHumanDate(rangeMatch[1])
    const end = parseStrictIsoDate(rangeMatch[2]) || parseHumanDate(rangeMatch[2])
    if (!start) {
      const partialStart = /^(\d{1,2})$/.exec(rangeMatch[1].trim())
      const endHuman = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(rangeMatch[2].trim())
        || /^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/i.exec(rangeMatch[2].trim())
      if (partialStart && endHuman) {
        const monthNames = { januari:'01', jan:'01', februari:'02', feb:'02', maret:'03', mar:'03', april:'04', apr:'04', mei:'05', may:'05', juni:'06', jun:'06', juli:'07', jul:'07', agustus:'08', agu:'08', ags:'08', september:'09', sep:'09', oktober:'10', okt:'10', november:'11', nov:'11', desember:'12', des:'12' }
        const isNamedMonth = Number.isNaN(Number(endHuman[2]))
        const month = isNamedMonth ? monthNames[endHuman[2].toLowerCase()] : endHuman[2].padStart(2, '0')
        const yearValue = isNamedMonth ? endHuman[3] : endHuman[3]
        if (month) start = parseStrictIsoDate(`${yearValue}-${month}-${partialStart[1].padStart(2, '0')}`)
      }
    }
    if (!start || !end) {
      return { ok: false, error: 'Tanggal pada rentang tidak valid (gunakan YYYY-MM-DD s/d YYYY-MM-DD)' }
    }
    if (end < start) {
      return { ok: false, error: 'Tanggal selesai tidak boleh lebih awal dari tanggal mulai' }
    }
    return { ok: true, value: `${start} s/d ${end}` }
  }

  return {
    ok: false,
    error: isSingleDateField(field)
      ? 'Format tanggal harus YYYY-MM-DD (contoh: 1990-05-12)'
      : 'Format tanggal harus YYYY-MM-DD atau YYYY-MM-DD s/d YYYY-MM-DD (contoh: 2026-09-01 s/d 2026-09-05)',
  }
}

export function parseOpsiField(rawOpsi) {
  if (Array.isArray(rawOpsi)) return rawOpsi
  if (typeof rawOpsi === 'string') {
    try {
      const parsed = JSON.parse(rawOpsi)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

export function opsiUntukField(field, rowValues = {}, allFields = []) {
  if (!field) return []
  const bersyarat = typeof field.opsi_bersyarat === 'string'
    ? (() => { try { return JSON.parse(field.opsi_bersyarat) } catch { return null } })()
    : field.opsi_bersyarat
  if (bersyarat?.depends_on) {
    const driverKey = bersyarat.depends_on
    const driverVal = rowValues?.[driverKey]
    if (!driverVal) return { waitingOn: allFields.find(f => f.field_key === driverKey)?.label || driverKey, options: [] }
    const matchedDriver = Object.keys(bersyarat.options || {}).find(k => samaTeks(k, driverVal))
    return { waitingOn: null, options: matchedDriver ? (bersyarat.options[matchedDriver] || []) : [] }
  }
  return { waitingOn: null, options: parseOpsiField(field.opsi_pilihan) }
}

export function validasiPilihan(raw, field, rowValues = {}, allFields = []) {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return { ok: true, value: null }
  }
  const { waitingOn, options } = opsiUntukField(field, rowValues, allFields)
  if (waitingOn) {
    return { ok: false, error: `Kolom "${waitingOn}" harus diisi dengan benar terlebih dahulu` }
  }
  if (!options.length) {
    return { ok: true, value: String(raw).trim() }
  }
  const matched = options.find(opt => samaTeks(opt, raw))
  if (matched !== undefined) {
    return { ok: true, value: matched }
  }
  const normalize = value => String(value ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/sederajat/g, '').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ')
  const input = normalize(raw)
  const keyLabel = `${field.field_key || ''} ${field.label || ''}`.toLowerCase()
  let alias = null
  if (/jenis.?kelamin|gender/.test(keyLabel)) {
    if (input === 'l') alias = options.find(opt => /laki laki|pria/.test(normalize(opt)))
    if (input === 'p') alias = options.find(opt => /perempuan|wanita/.test(normalize(opt)))
  }
  if (!alias && /pendidikan|ijazah/.test(keyLabel) && /sma\s*smk/.test(input)) {
    alias = options.find(opt => /sma\s*smk/.test(normalize(opt)))
  }
  if (!alias && /penangkapan/.test(input)) {
    alias = options.find(opt => /penangkapan/.test(normalize(opt)) && /alat tangkap/.test(normalize(opt)))
  }
  if (!alias) alias = options.find(opt => normalize(opt) === input)
  if (alias !== undefined && alias !== null) return { ok: true, value: alias }
  return {
    ok: false,
    error: `Pilihan tidak sesuai dropdown (${options.join(', ')})`,
  }
}

export function validasiSel(raw, field, rowValues = {}, allFields = [], { checkRequired = true } = {}) {
  const empty = raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')
  if (empty) {
    if (checkRequired && field?.wajib) {
      return { ok: false, value: null, error: `${field.label} wajib diisi` }
    }
    return { ok: true, value: null }
  }

  switch (field?.tipe) {
    case 'tanggal':
      return validasiTanggal(raw, field)
    case 'pilihan':
      return validasiPilihan(raw, field, rowValues, allFields)
    case 'angka': {
      const parsed = parseAngka(raw)
      if (parsed === null) {
        return { ok: false, value: raw, error: 'Harus berupa angka yang valid' }
      }
      return { ok: true, value: parsed }
    }
    case 'file':
      return { ok: true, value: String(raw).trim() }
    default:
      return { ok: true, value: raw instanceof Date ? (dateObjectToIso(raw) || String(raw)) : String(raw).trim() }
  }
}

export function formatDisplayCell(val) {
  if (val === null || val === undefined) return ''
  if (val instanceof Date) return dateObjectToIso(val) || String(val)
  return String(val)
}

/**
 * Cek kecocokan tanggal filter (YYYY-MM-DD) terhadap isi tanggal tunggal atau rentang ("YYYY-MM-DD s/d YYYY-MM-DD").
 */
export function tanggalCocok(rawValue, selectedDate) {
  if (!selectedDate) return true
  const s = String(rawValue ?? '').trim()
  if (!s) return false
  const parts = s.split(/\s*(?:s\/d|s\.d\.?|sd)\s*/i).map(x => x.trim().slice(0, 10))
  if (parts.length >= 2 && parts[0] && parts[1]) {
    return selectedDate >= parts[0] && selectedDate <= parts[1]
  }
  return parts[0] === selectedDate
}

/**
 * Daftar kolom filter standar untuk Data Bulanan (Tanggal Pelatihan, Bidang Pelatihan, Provinsi, Jenis Kelamin).
 */
export function daftarFilterBulanan(fields = []) {
  const rules = [
    ['tanggal', /tanggal.*(latih|pelatihan)|tanggal_pelatihan/i],
    ['bidang', /bidang.*(latih|usaha|keahlian)|bidang_pelatihan|berdasarkan_keahlian/i],
    ['provinsi', /provinsi/i],
    ['gender', /jenis.?kelamin|gender/i],
  ]
  return rules
    .map(([key, re]) => ({
      key,
      field: fields.find(f => f.aktif !== false && re.test(`${f.field_key} ${f.label || ''}`)),
    }))
    .filter(x => x.field)
}

/**
 * Validasi seluruh baris Excel terhadap hasil mapping kolom.
 */
export function validasiSemuaBarisExcel(rows = [], mapping = {}, fieldDefs = [], firstExcelRow = 2) {
  const mappedEntries = Object.entries(mapping).filter(([, fd]) => !!fd)
  const mappedHeaders = Object.keys(mapping)
  const mappedFieldKeys = new Set(mappedEntries.map(([, fd]) => fd.field_key))

  const rowResults = []
  let invalidRowCount = 0
  let invalidCellCount = 0
  let nonEmptyCount = 0

  rows.forEach((rawRow, idx) => {
    const excelRow = firstExcelRow + idx
    const isEmpty = mappedHeaders.every(h => {
      const v = rawRow?.[h]
      return v === null || v === undefined || String(v).trim() === ''
    })
    if (isEmpty) {
      rowResults.push({
        rowIndex: idx,
        excelRow,
        isEmpty: true,
        errorsByKey: {},
        errorsByHeader: {},
        normalizedValues: {},
        rawRow,
      })
      return
    }

    nonEmptyCount++
    const normalizedValues = {}
    const errorsByKey = {}
    const errorsByHeader = {}

    // Pass 1: isi kolom selain pilihan bersyarat dulu agar depends_on terbaca kanonik
    for (const [header, fd] of mappedEntries) {
      const bersyarat = typeof fd.opsi_bersyarat === 'string'
        ? (() => { try { return JSON.parse(fd.opsi_bersyarat) } catch { return null } })()
        : fd.opsi_bersyarat
      if (bersyarat?.depends_on) continue
      const res = validasiSel(rawRow?.[header], fd, normalizedValues, fieldDefs, { checkRequired: true })
      if (res.ok) {
        normalizedValues[fd.field_key] = res.value
      } else {
        errorsByKey[fd.field_key] = res.error
        errorsByHeader[header] = res.error
      }
    }

    // Pass 2: kolom dengan opsi_bersyarat
    for (const [header, fd] of mappedEntries) {
      const bersyarat = typeof fd.opsi_bersyarat === 'string'
        ? (() => { try { return JSON.parse(fd.opsi_bersyarat) } catch { return null } })()
        : fd.opsi_bersyarat
      if (!bersyarat?.depends_on) continue
      const res = validasiSel(rawRow?.[header], fd, normalizedValues, fieldDefs, { checkRequired: true })
      if (res.ok) {
        normalizedValues[fd.field_key] = res.value
      } else {
        errorsByKey[fd.field_key] = res.error
        errorsByHeader[header] = res.error
      }
    }

    // Cek kolom wajib yang tidak dipetakan sama sekali dari header Excel
    for (const fd of fieldDefs) {
      if (fd.aktif !== false && fd.wajib && fd.tipe !== 'file' && !mappedFieldKeys.has(fd.field_key)) {
        errorsByKey[fd.field_key] = `Kolom wajib "${fd.label}" belum dipetakan`
      }
    }

    const errKeys = Object.keys(errorsByKey)
    if (errKeys.length > 0) {
      invalidRowCount++
      invalidCellCount += errKeys.length
    }

    rowResults.push({
      rowIndex: idx,
      excelRow,
      isEmpty: false,
      errorsByKey,
      errorsByHeader,
      normalizedValues,
      rawRow,
    })
  })

  return { rowResults, invalidRowCount, invalidCellCount, nonEmptyCount }
}
