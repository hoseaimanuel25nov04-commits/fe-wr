/**
 * components/ColumnMappingScreen.jsx
 * Layar cocokkan kolom Excel ke field_definitions sebelum import,
 * dilengkapi validasi format (tanggal, dropdown/pilihan, angka, kolom wajib)
 * dengan highlight merah untuk sel yang tidak sesuai ketentuan.
 */
import { useMemo, useState } from 'react'
import { ArrowRight, CheckCircle, AlertCircle, HelpCircle, AlertTriangle } from 'lucide-react'
import { formatDisplayCell, validasiSemuaBarisExcel } from '../lib/validasiExcel'

export default function ColumnMappingScreen({
  excelHeaders,
  fieldDefs,
  initialMapping,
  rows = null,
  onConfirm,
  onCancel,
  barisJudul = 1,
  jumlahBaris = null,
  loading = false,
  progress = null,
}) {
  const [mapping, setMapping] = useState(initialMapping)
  const [onlyErrors, setOnlyErrors] = useState(false)

  const usedFieldKeys = Object.values(mapping)
    .filter(Boolean)
    .map(fd => fd.field_key)

  const unmappedCount = excelHeaders.filter(h => !mapping[h]).length

  function handleFieldSelect(header, fieldKey) {
    const fd = fieldDefs.find(f => f.field_key === fieldKey) || null
    setMapping(prev => ({ ...prev, [header]: fd }))
  }

  const validation = useMemo(() => {
    if (!Array.isArray(rows) || rows.length === 0) return null
    return validasiSemuaBarisExcel(rows, mapping, fieldDefs, (barisJudul || 1) + 1)
  }, [rows, mapping, fieldDefs, barisJudul])

  const mappedHeaders = useMemo(
    () => excelHeaders.filter(h => !!mapping[h]),
    [excelHeaders, mapping],
  )

  const previewRows = useMemo(() => {
    if (!validation) return []
    const nonEmpty = validation.rowResults.filter(r => !r.isEmpty)
    if (onlyErrors || validation.invalidRowCount > 0) {
      const invalidOnes = nonEmpty.filter(r => Object.keys(r.errorsByKey).length > 0)
      if (onlyErrors) return invalidOnes.slice(0, 100)
      if (invalidOnes.length > 0) return invalidOnes.slice(0, 50)
    }
    return nonEmpty.slice(0, 20)
  }, [validation, onlyErrors])

  const hasInvalidFormat = (validation?.invalidRowCount || 0) > 0

  return (
    <div className="space-y-4">
      <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg p-3 text-sm text-amber-800 dark:text-amber-300">
        <strong>Cocokkan kolom Excel ke field sistem.</strong> Tanggal dan kolom pilihan (dropdown) harus sesuai format sistem; data yang tidak sesuai format akan mendapat <strong>highlight merah</strong> dan tidak dapat diimpor sebelum diperbaiki.
      </div>

      {/* Header info */}
      <div className="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400 border-b border-gray-200 dark:border-gray-700 pb-2 flex-wrap gap-2">
        <span>
          {excelHeaders.length} kolom{jumlahBaris !== null ? ` · ${jumlahBaris} baris data` : ''} ditemukan di file
          {barisJudul > 1 && ` · judul kolom dibaca dari baris ke-${barisJudul} (baris di atasnya dianggap judul laporan)`}
        </span>
        {unmappedCount > 0 && (
          <span className="text-amber-600 dark:text-amber-400">{unmappedCount} belum dicocokkan</span>
        )}
      </div>

      {/* Mapping rows */}
      <div className="space-y-2 max-h-[34vh] overflow-y-auto pr-1">
        {excelHeaders.map(header => {
          const matched = mapping[header]
          return (
            <div key={header} className="flex items-center gap-3 p-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/50">
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                  {header}
                </div>
              </div>

              <ArrowRight size={16} className="text-gray-400 flex-shrink-0" />

              <div className="flex-1 min-w-0">
                <select
                  value={matched?.field_key || ''}
                  onChange={(e) => handleFieldSelect(header, e.target.value)}
                  className="form-select text-sm w-full"
                >
                  <option value="">- Belum Dikenal -</option>
                  {fieldDefs
                    .filter(fd => fd.aktif && (fd.field_key === matched?.field_key || !usedFieldKeys.includes(fd.field_key)))
                    .map(fd => (
                      <option key={fd.field_key} value={fd.field_key}>
                        {fd.label}
                        {fd.is_identitas ? ' (identitas)' : ''}
                      </option>
                    ))}
                </select>
              </div>

              <div className="flex-shrink-0">
                {matched ? (
                  <CheckCircle size={16} className="text-emerald-500" />
                ) : (
                  <HelpCircle size={16} className="text-amber-400" />
                )}
              </div>
            </div>
          )
        })}
      </div>

      {/* Validation summary & highlighted preview */}
      {validation && validation.nonEmptyCount > 0 && (
        <div className="space-y-2.5">
          {hasInvalidFormat ? (
            <div className="rounded-lg border border-rose-300 bg-rose-50 dark:border-rose-800 dark:bg-rose-950/40 p-3 text-xs text-rose-800 dark:text-rose-200 space-y-1.5">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2 font-semibold">
                  <AlertTriangle size={16} className="text-rose-600 dark:text-rose-400 flex-shrink-0" />
                  <span>
                    Ditemukan {validation.invalidRowCount.toLocaleString('id-ID')} baris ({validation.invalidCellCount.toLocaleString('id-ID')} sel) dengan format tidak sesuai ketentuan
                  </span>
                </div>
                <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium">
                  <input
                    type="checkbox"
                    checked={onlyErrors}
                    onChange={e => setOnlyErrors(e.target.checked)}
                    className="rounded border-rose-300 text-rose-600"
                  />
                  <span>Tampilkan hanya baris bermasalah</span>
                </label>
              </div>
              <p className="text-[11px] leading-relaxed">
                Sel bertanda merah tidak sesuai format (misalnya Tanggal Pelatihan harus <code>YYYY-MM-DD</code> atau <code>YYYY-MM-DD s/d YYYY-MM-DD</code>, Tanggal Lahir harus <code>YYYY-MM-DD</code>, dan kolom dropdown harus sama dengan pilihan sistem). Perbaiki file Excel Anda lalu unggah ulang.
              </p>
            </div>
          ) : (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/30 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
              <CheckCircle size={15} className="text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
              <span>
                Semua <strong>{validation.nonEmptyCount.toLocaleString('id-ID')}</strong> baris data sesuai format tanggal dan pilihan dropdown sistem.
              </span>
            </div>
          )}

          {mappedHeaders.length > 0 && previewRows.length > 0 && (
            <div className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden">
              <div className="px-3 py-2 bg-gray-50 dark:bg-gray-800/70 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between text-[11px] text-gray-500 dark:text-gray-400">
                <span className="font-semibold">
                  {hasInvalidFormat
                    ? `Pratinjau Baris Bermasalah (menampilkan ${previewRows.length} dari ${validation.invalidRowCount} baris bermasalah)`
                    : `Pratinjau Data (${previewRows.length} baris pertama)`}
                </span>
                <span>Sorot sel merah untuk melihat detail kesalahan format</span>
              </div>
              <div className="overflow-x-auto max-h-[30vh]">
                <table className="text-xs border-collapse w-full" style={{ minWidth: 'max-content' }}>
                  <thead className="sticky top-0 z-10 bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300">
                    <tr>
                      <th className="px-2.5 py-2 text-center font-semibold border-b border-r border-gray-200 dark:border-gray-700">Baris</th>
                      {mappedHeaders.map(h => (
                        <th key={h} className="px-2.5 py-2 text-left font-semibold border-b border-gray-200 dark:border-gray-700 whitespace-nowrap">
                          {mapping[h]?.label || h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                    {previewRows.map(rowRes => {
                      const rowHasErr = Object.keys(rowRes.errorsByKey).length > 0
                      return (
                        <tr key={rowRes.excelRow} className={rowHasErr ? 'bg-rose-50/40 dark:bg-rose-950/15' : ''}>
                          <td className="px-2.5 py-1.5 text-center tabular-nums text-gray-500 border-r border-gray-200 dark:border-gray-700 font-medium">
                            {rowRes.excelRow}
                          </td>
                          {mappedHeaders.map(h => {
                            const fd = mapping[h]
                            const errMsg = rowRes.errorsByHeader[h] || rowRes.errorsByKey[fd.field_key]
                            const rawText = formatDisplayCell(rowRes.rawRow?.[h])
                            return (
                              <td
                                key={h}
                                title={errMsg || rawText}
                                className={`px-2.5 py-1.5 whitespace-nowrap max-w-[240px] ${
                                  errMsg
                                    ? 'bg-rose-100 dark:bg-rose-900/50 text-rose-900 dark:text-rose-100 border border-rose-400 dark:border-rose-700 font-medium'
                                    : 'text-gray-700 dark:text-gray-300'
                                }`}
                              >
                                <div className="truncate">{rawText || <span className="text-gray-400 italic">(kosong)</span>}</div>
                                {errMsg && (
                                  <div className="text-[10px] text-rose-700 dark:text-rose-200 whitespace-normal leading-tight mt-0.5">
                                    {errMsg}
                                  </div>
                                )}
                              </td>
                            )
                          })}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Unmapped warning */}
      {unmappedCount > 0 && (
        <div className="flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 rounded-lg">
          <AlertCircle size={14} />
          {unmappedCount} kolom tidak dicocokkan akan masuk ke data cadangan
        </div>
      )}

      {/* Actions */}
      <div className="flex gap-3 pt-2">
        <button onClick={onCancel} disabled={loading} className="btn-secondary flex-1 disabled:opacity-50">
          Batal
        </button>
        <button
          onClick={() => onConfirm(mapping)}
          disabled={loading || hasInvalidFormat}
          title={hasInvalidFormat ? 'Perbaiki data yang ditandai highlight merah sebelum mengimpor' : undefined}
          className="btn-primary flex-1 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {loading && progress
            ? `Mengimpor ${progress.done.toLocaleString('id-ID')} / ${progress.total.toLocaleString('id-ID')}`
            : hasInvalidFormat
              ? 'Perbaiki Highlight Merah Dulu'
              : 'Import Data'}
        </button>
      </div>
      {loading && progress && (
        <div className="space-y-1" role="status" aria-live="polite">
          <div className="h-2 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700">
            <div className="h-full rounded-full bg-blue-600 transition-[width]" style={{ width: `${progress.total ? Math.min(100, progress.done / progress.total * 100) : 0}%` }} />
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400">Data dikirim bertahap supaya impor besar tidak terputus.</p>
        </div>
      )}
    </div>
  )
}
