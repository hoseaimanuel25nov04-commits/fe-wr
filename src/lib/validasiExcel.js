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

  const rangeMatch = /^(\d{4}-\d{2}-\d{2})\s*(?:s\/d|s\.d\.?|sd)\s*(\d{4}-\d{2}-\d{2})$/i.exec(s)
  if (rangeMatch) {
    if (isSingleDateField(field)) {
      return { ok: false, error: 'Harus 1 tanggal format YYYY-MM-DD (contoh: 1990-05-12), bukan rentang' }
    }
    const start = parseStrictIsoDate(rangeMatch[1])
    const end = parseStrictIsoDate(rangeMatch[2])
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
