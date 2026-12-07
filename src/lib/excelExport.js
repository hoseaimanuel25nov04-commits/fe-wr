/**
 * lib/excelExport.js
 * Export data ke Excel menggunakan SheetJS (xlsx)
 * Dilengkapi proteksi terhadap Formula Injection (CWE-1236 / DDE Attack)
 * serta format kolom otomatis agar rapi dan tidak kekecilan.
 */
import * as XLSX from 'xlsx'
import { bacaTabel } from './bacaTabelExcel'
import { berkasUntukExcel, tautanDariTeks } from './tautan'
import { formatTanggalRingkas, isSingleDateField, parseOpsiField } from './validasiExcel'

/**
 * Sanitasi nilai sel dari potensi eksekusi formula jahat.
 * Mencegah karakter =, +, -, @, \t, \r dieksekusi sebagai formula saat dibuka di Excel.
 */
export function sanitizeCellValue(val) {
  if (val === null || val === undefined) return ''
  if (typeof val === 'number' || typeof val === 'boolean') return val
  const str = String(val)
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`
  }
  return str
}

/**
 * Sanitasi array of objects sebelum dimasukkan ke json_to_sheet
 */
export function sanitizeRows(rows) {
  return (rows || []).map(row => {
    const clean = {}
    for (const [k, v] of Object.entries(row)) {
      clean[k] = sanitizeCellValue(v)
    }
    return clean
  })
}

export function sanitizeSheetName(name, fallback = 'Data') {
  const cleaned = String(name || fallback)
    .replace(/[:\\/?*\[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31)
  return cleaned || fallback
}

/**
 * Rapikan worksheet Excel: hitung lebar kolom otomatis dari header & isi,
 * atur tinggi baris, freeze header, dan format angka.
 */
export function autoFitWorksheet(ws, {
  minWidth = 14,
  maxWidth = 58,
  headerHeight = 26,
  rowHeight = 20,
  freezeHeader = true,
  autoFilter = false,
  rupiahCols = [],
  numericCols = [],
} = {}) {
  if (!ws || !ws['!ref']) return ws
  const range = XLSX.utils.decode_range(ws['!ref'])
  const rupiahSet = new Set(rupiahCols)
  const numericSet = new Set(numericCols)
  const maxSampleRow = Math.min(range.e.r, range.s.r + 2000)

  const cols = []
  for (let c = range.s.c; c <= range.e.c; c++) {
    let maxLen = minWidth - 4
    const isRupiahCol = rupiahSet.has(c)
    const isNumericCol = numericSet.has(c)
    for (let r = range.s.r; r <= maxSampleRow; r++) {
      const addr = XLSX.utils.encode_cell({ r, c })
      const cell = ws[addr]
      if (!cell || cell.v === null || cell.v === undefined) continue
      if (r > range.s.r && cell.t === 'n') {
        if (isRupiahCol) cell.z = '#,##0'
        else if (isNumericCol) cell.z = '#,##0.##'
      }
      const text = cell.t === 'n'
        ? (isRupiahCol ? `Rp ${Number(cell.v).toLocaleString('id-ID')}` : Number(cell.v).toLocaleString('id-ID'))
        : String(cell.v)
      for (const line of text.split(/\r?\n/)) {
        if (line.length > maxLen) maxLen = line.length
      }
    }
    // Beri ruang ekstra untuk header (tombol filter & padding) agar teks tidak terpotong
    const headerCell = ws[XLSX.utils.encode_cell({ r: range.s.r, c })]
    const headerLen = headerCell?.v ? String(headerCell.v).length + (autoFilter ? 5 : 3) : 0
    const width = Math.min(maxWidth, Math.max(minWidth, maxLen + 4, headerLen))
    cols[c] = { wch: width }
  }
  ws['!cols'] = cols

  const rowCount = range.e.r - range.s.r + 1
  if (rowCount > 0 && rowCount <= 5000) {
    ws['!rows'] = Array.from({ length: rowCount }, (_, i) => ({
      hpt: i === 0 && freezeHeader ? headerHeight : rowHeight,
    }))
  }
  if (freezeHeader && range.e.r >= range.s.r) {
    ws['!freeze'] = { xSplit: 0, ySplit: 1, topLeftCell: 'A2', activePane: 'bottomLeft', state: 'frozen' }
  }
  if (autoFilter && range.e.r >= range.s.r + 1) {
    ws['!autofilter'] = { ref: ws['!ref'] }
  }
  return ws
}

/**
 * Export data entries (level bulan) ke Excel
 * @param {Object} options
 */
export function exportDataEntries({ entries, fieldDefs, jenisDataJudul, periodLabel, uptKey, uptLabelOf }) {
  const sortedFields = fieldDefs.filter(fd => fd.aktif !== false).sort((a, b) => (a.urutan || 0) - (b.urutan || 0))
  const baseHeaders = sortedFields.map(fd => fd.label)
  const headers = uptLabelOf ? ['UPT', ...baseHeaders] : baseHeaders
  const fieldKeys = sortedFields.map(fd => fd.field_key)

  const rows = entries.map(entry => {
    const row = {}
    if (uptLabelOf) row['UPT'] = sanitizeCellValue(uptLabelOf(entry.upt_key))
    fieldKeys.forEach((key, i) => {
      const f = sortedFields[i]
      const rawVal = entry.data_json?.[key] ?? entry[key] ?? ''
      const displayValue = f.tipe === 'tanggal' ? formatTanggalRingkas(rawVal) : rawVal
      row[baseHeaders[i]] = f.tipe === 'file' ? sanitizeCellValue(berkasUntukExcel(rawVal)) : sanitizeCellValue(displayValue)
    })
    return row
  })

  const ws = XLSX.utils.json_to_sheet(rows, { header: headers })

  // Ubah URL yang tersimpan di kolom bulanan menjadi hyperlink Excel.
  entries.forEach((entry, rowIndex) => {
    sortedFields.forEach((field, fieldIndex) => {
      const rawVal = entry.data_json?.[field.field_key] ?? entry[field.field_key] ?? ''
      const link = tautanDariTeks(rawVal)
      if (!link) return
      const colIndex = headers.indexOf(baseHeaders[fieldIndex])
      const address = XLSX.utils.encode_cell({ r: rowIndex + 1, c: colIndex })
      const cell = ws[address]
      if (!cell) return
      cell.t = 's'
      cell.v = sanitizeCellValue(link.label || link.url)
      cell.l = { Target: link.url, Tooltip: link.url }
    })
  })

  const numericCols = []
  const rupiahCols = []
  sortedFields.forEach((f, idx) => {
    const colIdx = idx + (uptLabelOf ? 1 : 0)
    if (f.tipe === 'angka') {
      numericCols.push(colIdx)
      if (/pagu|realisasi|pnbp|rp|rupiah/i.test(`${f.field_key} ${f.label || ''}`)) rupiahCols.push(colIdx)
    }
  })

  autoFitWorksheet(ws, {
    minWidth: 16,
    maxWidth: 55,
    freezeHeader: true,
    autoFilter: true,
    numericCols,
    rupiahCols,
  })

  const wb = XLSX.utils.book_new()
  const sheetName = sanitizeSheetName(periodLabel || 'Data Detail', 'Data Detail')
  XLSX.utils.book_append_sheet(wb, ws, sheetName)

  const summaryData = [
    ['Informasi Ekspor Data PUSLATKP', ''],
    ['Jenis Data', sanitizeCellValue(jenisDataJudul)],
    ['Periode', sanitizeCellValue(periodLabel)],
    ['UPT', sanitizeCellValue(uptKey || 'Semua')],
    ['Total Data', entries.length],
    ['Diekspor pada', new Date().toLocaleString('id-ID')],
  ]
  const wsSummary = XLSX.utils.aoa_to_sheet(summaryData)
  autoFitWorksheet(wsSummary, { minWidth: 20, maxWidth: 60, freezeHeader: false })
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Ringkasan')

  const filename = `${jenisDataJudul}_${periodLabel}_${uptKey || 'semua'}.xlsx`
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9_.-]/g, '')

  XLSX.writeFile(wb, filename)
}

/**
 * Export rekap nilai (level tahun/triwulan/minggu)
 */
export function exportRekapNilai({ rekapData, fieldDefs, jenisDataJudul, periodLabel }) {
  const headers = ['Periode', 'UPT', ...fieldDefs.map(fd => fd.label)]
  const rows = rekapData.map(item => {
    const row = {
      Periode: sanitizeCellValue(periodLabel),
      UPT: sanitizeCellValue(item.upt_key),
    }
    fieldDefs.forEach(fd => {
      const raw = item.values?.[fd.field_key] ?? ''
      row[fd.label] = fd.tipe === 'file' ? sanitizeCellValue(berkasUntukExcel(raw)) : sanitizeCellValue(raw)
    })
    return row
  })

  const numericCols = []
  const rupiahCols = []
  fieldDefs.forEach((f, idx) => {
    if (f.tipe === 'angka') {
      numericCols.push(idx + 2)
      if (/pagu|realisasi|pnbp|rp|rupiah/i.test(`${f.field_key} ${f.label || ''}`)) rupiahCols.push(idx + 2)
    }
  })

  const ws = XLSX.utils.json_to_sheet(rows, { header: headers })
  autoFitWorksheet(ws, {
    minWidth: 16,
    maxWidth: 55,
    freezeHeader: true,
    autoFilter: true,
    numericCols,
    rupiahCols,
  })
  const wb = XLSX.utils.book_new()
  const sheet = sanitizeSheetName(periodLabel || 'Rekap', 'Rekap')
  XLSX.utils.book_append_sheet(wb, ws, sheet)

  const filename = `Rekap_${jenisDataJudul}_${periodLabel}.xlsx`
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9_.-]/g, '')

  XLSX.writeFile(wb, filename)
}

/**
 * Export hasil auto-agregasi persis sesuai tampilan tabel di layar (Total & Breakdown Mingguan)
 */
export function exportAgregasiBreakdown({
  jenisDataJudul,
  periodLabel,
  uptKey,
  fieldDefs,
  totals = {},
  weekRows = []
}) {
  const numFields = fieldDefs.filter(f => f.tipe === 'angka')
  const headers = ['Periode Minggu', ...numFields.map(f => f.label), 'Status']

  const rows = weekRows.map(w => {
    const row = {
      'Periode Minggu': sanitizeCellValue(w.period?.label || `Minggu ke-${w.period?.minggu_ke}`),
    }
    numFields.forEach(f => {
      row[f.label] = w.values[f.field_key] !== undefined && w.values[f.field_key] !== null
        ? sanitizeCellValue(w.values[f.field_key])
        : 0
    })
    row['Status'] = sanitizeCellValue(w.hasData ? 'Terisi' : 'Kosong')
    return row
  })

  const totalRow = {
    'Periode Minggu': 'TOTAL AKUMULASI',
  }
  numFields.forEach(f => {
    totalRow[f.label] = sanitizeCellValue(totals[f.field_key] ?? 0)
  })
  totalRow['Status'] = '-'
  rows.push(totalRow)

  const numericCols = numFields.map((_, idx) => idx + 1)
  const rupiahCols = numFields
    .map((f, idx) => (/pagu|realisasi|pnbp|rp|rupiah/i.test(`${f.field_key} ${f.label || ''}`) ? idx + 1 : -1))
    .filter(idx => idx >= 0)

  const ws = XLSX.utils.json_to_sheet(rows, { header: headers })
  autoFitWorksheet(ws, {
    minWidth: 16,
    maxWidth: 50,
    freezeHeader: true,
    numericCols,
    rupiahCols,
  })
  const wb = XLSX.utils.book_new()
  const sheetName = sanitizeSheetName(periodLabel || 'Agregasi', 'Agregasi')
  XLSX.utils.book_append_sheet(wb, ws, sheetName)

  const summaryData = [
    ['Laporan Auto-Agregasi Data PUSLATKP', ''],
    ['Jenis Data', sanitizeCellValue(jenisDataJudul)],
    ['Periode Agregasi', sanitizeCellValue(periodLabel)],
    ['UPT / Balai', sanitizeCellValue(uptKey || 'Semua')],
    ['Jumlah Minggu Terisi', `${weekRows.filter(w => w.hasData).length} dari ${weekRows.length} minggu`],
    ['Tanggal Ekspor', new Date().toLocaleString('id-ID')],
  ]
  const wsSummary = XLSX.utils.aoa_to_sheet(summaryData)
  autoFitWorksheet(wsSummary, { minWidth: 22, maxWidth: 60, freezeHeader: false })
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Ringkasan')

  const filename = `Agregasi_${jenisDataJudul}_${periodLabel}_${uptKey || 'semua'}.xlsx`
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9_.-]/g, '')

  XLSX.writeFile(wb, filename)
}

/**
 * Export tabel rekap ringkasan UPT/Balai persis sesuai filter dan tampilan tabel di layar
 */
export function exportTabelRekapRingkasan({
  periodLabel,
  filterInfo = {},
  tableRows = [],
  totals = {}
}) {
  const headers = [
    'Nama UPT/Balai',
    'Jenis Data',
    'Pelatihan',
    'Peserta',
    'Pagu (Rp)',
    'Realisasi (Rp)',
    'Status'
  ]

  const rows = tableRows.map(r => ({
    'Nama UPT/Balai': sanitizeCellValue(r.upt_label),
    'Jenis Data': sanitizeCellValue(r.jenis),
    'Pelatihan': Number(r.pelatihan) || 0,
    'Peserta': Number(r.peserta) || 0,
    'Pagu (Rp)': Number(r.pagu) || 0,
    'Realisasi (Rp)': Number(r.realisasi) || 0,
    'Status': sanitizeCellValue(r.status),
  }))

  rows.push({
    'Nama UPT/Balai': 'TOTAL',
    'Jenis Data': '-',
    'Pelatihan': Number(totals.pelatihan) || 0,
    'Peserta': Number(totals.peserta) || 0,
    'Pagu (Rp)': Number(totals.pagu) || 0,
    'Realisasi (Rp)': Number(totals.realisasi) || 0,
    'Status': '-',
  })

  const ws = XLSX.utils.json_to_sheet(rows, { header: headers })
  autoFitWorksheet(ws, {
    minWidth: 15,
    maxWidth: 48,
    freezeHeader: true,
    autoFilter: true,
    numericCols: [2, 3, 4, 5],
    rupiahCols: [4, 5],
  })
  const wb = XLSX.utils.book_new()
  const sheetName = sanitizeSheetName(periodLabel || 'Rekap UPT', 'Rekap UPT')
  XLSX.utils.book_append_sheet(wb, ws, sheetName)

  const summaryData = [
    ['Laporan Rekapitulasi Pelaporan UPT/Balai PUSLATKP', ''],
    ['Periode', sanitizeCellValue(periodLabel)],
    ['Tahun', sanitizeCellValue(filterInfo.tahun || '-')],
    ['Bulan', sanitizeCellValue(filterInfo.bulan || '-')],
    ['Triwulan', sanitizeCellValue(filterInfo.triwulan || '-')],
    ['Filter Jenis Data', sanitizeCellValue(filterInfo.jenisData || 'Semua')],
    ['Filter UPT', sanitizeCellValue(filterInfo.upt || 'Semua')],
    ['Total Baris Data', tableRows.length],
    ['Tanggal Ekspor', new Date().toLocaleString('id-ID')],
  ]
  const wsSummary = XLSX.utils.aoa_to_sheet(summaryData)
  autoFitWorksheet(wsSummary, { minWidth: 20, maxWidth: 60, freezeHeader: false })
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Info Laporan')

  const filename = `Rekap_Pelaporan_UPT_${periodLabel}_${filterInfo.tahun || ''}.xlsx`
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9_.-]/g, '')

  XLSX.writeFile(wb, filename)
}

/**
 * Export gabungan semua UPT (Admin) — multi-sheet
 */
export function exportGabunganSemuaUPT({ data, jenisDataJudul, tahun }) {
  const wb = XLSX.utils.book_new()

  const levels = ['tahun', 'triwulan', 'bulan', 'minggu']
  for (const level of levels) {
    const levelData = sanitizeRows(data[level] || [])
    if (levelData.length === 0) continue

    const ws = XLSX.utils.json_to_sheet(levelData)
    autoFitWorksheet(ws, { minWidth: 16, maxWidth: 55, freezeHeader: true, autoFilter: true })
    XLSX.utils.book_append_sheet(wb, ws, level.charAt(0).toUpperCase() + level.slice(1))
  }

  if (data.validasi && data.validasi.length > 0) {
    const wsV = XLSX.utils.json_to_sheet(sanitizeRows(data.validasi))
    autoFitWorksheet(wsV, { minWidth: 16, maxWidth: 50, freezeHeader: true })
    XLSX.utils.book_append_sheet(wb, wsV, 'Validasi')
  }

  if (data.kolomTidakDikenal && data.kolomTidakDikenal.length > 0) {
    const wsE = XLSX.utils.json_to_sheet(sanitizeRows(data.kolomTidakDikenal))
    autoFitWorksheet(wsE, { minWidth: 16, maxWidth: 60, freezeHeader: true })
    XLSX.utils.book_append_sheet(wb, wsE, 'Kolom Tidak Dikenal')
  }

  const filename = `Gabungan_${jenisDataJudul}_${tahun}.xlsx`
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9_.-]/g, '')
  XLSX.writeFile(wb, filename)
}

/**
 * Buat dan unduh file template Excel/CSV yang kolom-kolomnya dinamis mengikuti Jenis Data
 * @param {Object} options
 */
export function generateTemplateExcel({ fieldDefs = [], jenisDataJudul = 'Template', format = 'xlsx' }) {
  const activeFields = fieldDefs
    .filter(fd => fd.aktif !== false && fd.tipe !== 'file') // kolom berkas diisi lewat unggah di web, bukan Excel
    .sort((a, b) => (a.urutan || 0) - (b.urutan || 0))

  const headers = activeFields.map(f => f.label)

  const sampleRow = {}
  activeFields.forEach(f => {
    const opsi = parseOpsiField(f.opsi_pilihan)
    if (f.tipe === 'angka') {
      sampleRow[f.label] = f.field_key.includes('pagu') || f.field_key.includes('realisasi') ? 25000000 : 30
    } else if (f.tipe === 'tanggal') {
      sampleRow[f.label] = isSingleDateField(f) ? '1990-05-12' : '2026-09-01 s/d 2026-09-05'
    } else if (f.tipe === 'pilihan') {
      sampleRow[f.label] = opsi[0] || 'Pilihan 1'
    } else if (f.field_key === 'kode_kro') {
      sampleRow[f.label] = 'ABAC'
    } else if (f.field_key === 'kode_ro') {
      sampleRow[f.label] = 'ABAC.1'
    } else if (f.field_key === 'kode_komponen') {
      sampleRow[f.label] = 'ABAC.1.2'
    } else if (f.field_key === 'nik') {
      sampleRow[f.label] = '3171010101900001'
    } else if (f.field_key === 'nama') {
      sampleRow[f.label] = 'Nama Lengkap Peserta'
    } else {
      sampleRow[f.label] = `Contoh ${f.label}`
    }
  })

  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.json_to_sheet([sampleRow], { header: headers })
  autoFitWorksheet(ws, { minWidth: 18, maxWidth: 48, freezeHeader: true })
  XLSX.utils.book_append_sheet(wb, ws, 'Template Impor')

  // Daftar opsi dropdown per kolom pilihan agar user mudah menyamakan ketikan di Excel
  const dropdownRows = activeFields
    .filter(f => f.tipe === 'pilihan')
    .map(f => {
      const opsi = parseOpsiField(f.opsi_pilihan)
      const bersyarat = typeof f.opsi_bersyarat === 'string'
        ? (() => { try { return JSON.parse(f.opsi_bersyarat) } catch { return null } })()
        : f.opsi_bersyarat
      const teksOpsi = bersyarat?.options
        ? Object.entries(bersyarat.options).map(([k, v]) => `${k}: ${(v || []).join(', ')}`).join(' | ')
        : opsi.join(' | ')
      return [`Pilihan "${f.label}"`, sanitizeCellValue(teksOpsi || '-')]
    })

  const petunjukData = [
    ['Petunjuk Pengisian Template Impor Data PUSLATKP', ''],
    ['Jenis Data', sanitizeCellValue(jenisDataJudul)],
    ['Jumlah Kolom', headers.length],
    ['Format Tanggal Tunggal (mis. Tanggal Lahir)', 'YYYY-MM-DD (Contoh: 1990-05-12)'],
    ['Format Tanggal Pelatihan', 'YYYY-MM-DD (Contoh: 2026-09-01) atau rentang YYYY-MM-DD s/d YYYY-MM-DD (Contoh: 2026-09-01 s/d 2026-09-05)'],
    ['Aturan Dropdown / Pilihan', 'Ketikan pada kolom pilihan harus sama persis dengan daftar opsi di bawah (tidak boleh sembarang isi).'],
    ['PENTING', 'Jangan mengubah urutan maupun nama header baris pertama agar auto-matching akurat. Data yang tidak sesuai format akan ditandai highlight merah saat diunggah.'],
    ...dropdownRows,
  ]
  const wsPetunjuk = XLSX.utils.aoa_to_sheet(petunjukData)
  autoFitWorksheet(wsPetunjuk, { minWidth: 28, maxWidth: 90, freezeHeader: false })
  XLSX.utils.book_append_sheet(wb, wsPetunjuk, 'Petunjuk')

  const cleanTitle = jenisDataJudul.replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_.-]/g, '')
  const fileName = `Template_Impor_${cleanTitle}.${format.toLowerCase() === 'csv' ? 'csv' : 'xlsx'}`

  XLSX.writeFile(wb, fileName)
}

/**
 * Baca file Excel dan kembalikan { headers, rows }
 */
export async function readExcelFile(file) {
  return new Promise((resolve, reject) => {
    const MAX_SIZE = 30 * 1024 * 1024
    if (file.size > MAX_SIZE) {
      return reject(new Error('Ukuran file melebihi batas maksimum 30 MB'))
    }

    const reader = new FileReader()
    reader.onload = (e) => {
      try {
        const data = e.target.result
        const csv = /\.csv$/i.test(file.name || '')
        const wb = XLSX.read(data, { type: 'array', cellDates: true, ...(csv ? { raw: true } : {}) })
        const sheetName = wb.SheetNames[0]
        const ws = wb.Sheets[sheetName]
        const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, blankrows: true })
        const range = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : null
        if (range) {
          for (let r = range.s.r; r <= range.e.r; r++) {
            for (let c = range.s.c; c <= range.e.c; c++) {
              const cell = ws[XLSX.utils.encode_cell({ r, c })]
              const target = cell?.l?.Target || cell?.l?.target
              if (target && !String(target).startsWith('#')) {
                aoa[r] ||= []
                const label = String(cell.v ?? cell.w ?? '').trim()
                aoa[r][c] = label && label !== target ? `${label} — ${target}` : target
              }
            }
          }
        }
        const { headers, rows, barisJudul } = bacaTabel(aoa, ws['!merges'])
        resolve({ headers, rows, sheetName, barisJudul })
      } catch (err) {
        reject(err)
      }
    }
    reader.onerror = reject
    reader.readAsArrayBuffer(file)
  })
}
