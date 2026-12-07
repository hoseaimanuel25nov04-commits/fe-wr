/**
 * views/InputData/PeriodeTabs.jsx
 * Menangani form dinamis berdasarkan level_utama Jenis Data:
 * - level_utama === 'bulan': Hanya tab Bulan (rincian per-orang) + Banner 4 Minggu Pasangan + Validasi non-blocking
 * - level_utama === 'minggu': Tab Minggu (input form) + Tab Triwulan & Tahun (Auto-agregasi SUM otomatis)
 */
import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { db, getFeatures, laporanNihil } from '../../lib/db'
import { notify, confirmDialog, promptDialog, alertDialog, notifyDihapus } from '../../lib/dialog'
import { weekValues, applyAgregasi, agregasiOf, AGREGASI_SHORT } from '../../lib/agregasi'
import { useAuth } from '../../AuthContext'
import PeriodSelector from '../../components/PeriodSelector'
import DynamicForm, { FileValueDisplay } from '../../components/DynamicForm'
import Badge from '../../components/Badge'
import HasilHitung from '../../components/HasilHitung'
import { kolomHitungOf, denganHitung } from '../../lib/kolomHitung'
import Modal from '../../components/Modal'
import HapusMassalDialog from '../../components/HapusMassalDialog'
import ColumnMappingScreen from '../../components/ColumnMappingScreen'
import { Building2 } from 'lucide-react'
import { isPeriodLocked, formatTanggal } from '../../lib/deadline'
import { formatPeriodLabel, sortPeriods, weeksOfMonth, weeksOfQuarter, weeksOfYear, pickCurrentPeriod } from '../../lib/periods'
import { matchColumns, convertRows } from '../../lib/columnMatcher'
import { readExcelFile, exportDataEntries, exportRekapNilai, generateTemplateExcel, exportAgregasiBreakdown } from '../../lib/excelExport'
import { daftarFilterBulanan, parseOpsiField, tanggalCocok, validasiSemuaBarisExcel } from '../../lib/validasiExcel'
import KkpLoading from '../../components/KkpLoading'
import { tautanDariTeks } from '../../lib/tautan'
import {
  Upload, Plus, Download, CheckCircle2, AlertTriangle, AlertCircle,
  Trash2, Eye, Edit, Search, X, FileSpreadsheet, Loader2,
  TrendingUp, Calendar, Calculator, Check, ArrowRight, Layers, Copy
} from 'lucide-react'
import BulanAgregatView from './BulanAgregatView'
import BulanUploadView from './BulanUploadView'
import { isRupiahField, parseAngka, formatAngka, formatKetikan } from '../../lib/angka'
import TabelRO, { punyaKodeRO, KOLOM_TINGKAT, TINGKAT_ANGGARAN } from '../../components/TabelRO'
import KelolaStrukturAnggaran from './KelolaStrukturAnggaran'

const PENDING_MSG = 'Permintaan hapus terkirim ke Admin. Data baru benar-benar terhapus setelah Admin menyetujuinya di menu Permintaan Hapus.'
const formatBarisExcel = rows => {
  const sorted = [...new Set(rows)].sort((a, b) => a - b)
  const ranges = []
  for (const row of sorted) {
    const last = ranges[ranges.length - 1]
    if (last && row === last[1] + 1) last[1] = row
    else ranges.push([row, row])
  }
  const labels = ranges.slice(0, 30).map(([from, to]) => from === to ? `${from}` : `${from}–${to}`)
  return `${labels.join(', ')}${ranges.length > 30 ? `, … (${sorted.length} baris)` : ''}`
}

// Jenis data mingguan yang punya tombol Template/Upload Excel (satu baris Excel = satu baris data minggu itu)
const IMPOR_EXCEL_MINGGUAN = new Set(['data_anggaran'])
const samaTeks = (a, b) => String(a ?? '').trim().toLowerCase().replace(/\s+/g, ' ') === String(b ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

const EDIT_TERKIRIM = 'Permintaan edit terkirim ke Admin\n\n' +
  'Status baris ini sekarang "Pengajuan Edit". Isi datanya belum berubah dan tetap dihitung di Dashboard. Setelah Admin menyetujui, ' +
  'baris ini kembali menjadi Draft dan tombol Edit bisa Anda pakai untuk mengubah isinya.'

/**
 * Kunci baris yang dituju sebuah permintaan: baris_ke (rekap_nilai) atau id (data_entries), dari filter_json.
 * Permintaan tanpa filter baris (mis. Kosongkan Data Minggu Ini) berlaku untuk semua baris periode itu: ['*'].
 */
function kunciPermintaan(item, col) {
  const raw = item.filter_json
  const filters = typeof raw === 'string' ? JSON.parse(raw) : raw
  const f = (filters || []).find(x => x.col === col)
  if (!f) return ['*']
  return (Array.isArray(f.val) ? f.val : [f.val]).map(String)
}

// Jenis data mingguan yang angkanya berjalan (pagu/realisasi): minggu kosong bisa disalin dari minggu terakhir yang
// terisi, lalu UPT cukup memperbarui angkanya (mis. realisasi). Minggu sebelumnya tidak berubah.
const SALIN_MINGGU_LALU = new Set(['data_anggaran', 'pnbp_dan_mp_pnbp'])
const FIELD_ANGGARAN_MP = new Set(['pagu_mp_1', 'realisasi_mp_1', 'pagu_mp_2', 'realisasi_mp_2', 'pagu_mp_3', 'realisasi_mp_3', 'pagu_mp_4', 'realisasi_mp_4', 'pagu_mp_5', 'realisasi_mp_5'])
const FIELD_REFERENSI_ANGGARAN = ['kode_kro', 'nama_kro', 'kode_ro', 'nama_ro', 'kode_komponen', 'nama_komponen', 'kode_sub_komponen', 'nama_sub_komponen']

// Jenis data yang punya kotak "Target peserta" per minggu (tabel target_mingguan, migrasi_33). Boleh tidak diisi
// setiap minggu: Dashboard memakai target minggu terakhir yang terisi.
const TARGET_PESERTA = new Set(['masyarakat', 'aparatur'])

export function isBulananJenisData(jd) {
  if (!jd) return false
  // level_utama (NOT NULL di database) adalah penentu utama: 'bulan' = Input Bulanan, 'minggu' = Input Mingguan
  return jd.level_utama === 'bulan' || jd.mode_bulanan === 'agregasi' || jd.mode_bulanan === 'upload_file'
}

/**
 * langsungBaris (opsional, mingguan): buka langsung form Edit baris_ke ini ('baru' = form Tambah) untuk
 * initialPeriodId/initialUptKey tanpa menampilkan halaman input — dipakai tombol Edit di tabel rekap Input
 * Mingguan. onSelesai dipanggil saat form itu ditutup.
 */
export default function PeriodeTabs({ jenisData, allJenisData = [], onSaved, initialPeriodId, initialUptKey, langsungBaris, onSelesai }) {
  const { isAdmin, uptKey } = useAuth()
  const isMonthOnly = isBulananJenisData(jenisData)
  // Mingguan: input di level minggu; triwulan & tahun hanya rekap otomatis (tanpa upload). Bulanan: level bulan saja.
  const allowedLevels = isMonthOnly ? ['bulan'] : ['minggu']

  const [activeLevel, setActiveLevel] = useState(isMonthOnly ? 'bulan' : 'minggu')
  const [periods, setPeriods] = useState([])
  const [activePeriod, setActivePeriod] = useState(null)
  const [fieldDefs, setFieldDefs] = useState([])
  const [partnerFieldDefs, setPartnerFieldDefs] = useState([])

  // Data states
  // Mingguan: daftar baris/pelatihan (bawaan 1 baris). savedSnap = isi tersimpan terakhir { baris_ke: { field_key: nilai } }
  // untuk mendeteksi kolom yang dikosongkan / baris yang dihapus saat menyimpan.
  const [barisList, setBarisList] = useState([{ baris_ke: 1, values: {} }])
  // Pengajuan yang masih menunggu Admin: baris_ke (mingguan) & id entri (bulanan) -> 'edit' | 'hapus' ('*' = semua baris)
  const [editMenunggu, setEditMenunggu] = useState({ rekap: {}, entri: {} })
  // Minggu kosong: minggu terakhir yang sudah terisi, untuk tombol "Salin" { period, jumlah }
  const [mingguLalu, setMingguLalu] = useState(null)
  const [menyalin, setMenyalin] = useState(false)
  // Kolom yang terkunci di form Tambah (tombol + Data Anggaran): kode & uraian tingkat induk
  const [kolomKunci, setKolomKunci] = useState([])
  // Data Anggaran: daftar KRO/RO/Komponen balai ini dari Admin (anggaran_struktur); balai memilih dari daftar ini
  const [struktur, setStruktur] = useState([])
  const [kelolaStruktur, setKelolaStruktur] = useState(false)
  const [strukturDimuat, setStrukturDimuat] = useState(false)
  // Target peserta minggu ini: { ini: angka|null, lalu: { nilai, period }|null }
  const [target, setTarget] = useState(null)
  const [targetTeks, setTargetTeks] = useState('')
  const [menyimpanTarget, setMenyimpanTarget] = useState(false)
  const [savedSnap, setSavedSnap] = useState({})
  const [lateRekap, setLateRekap] = useState(false)
  const [features, setFeatures] = useState({ multiBaris: false, agregasi: false })
  useEffect(() => { getFeatures().then(setFeatures) }, [])
  const multiBaris = features.multiBaris && !!jenisData.multi_baris
  // Sebutan satu baris di tombol & judul: "pelatihan" hanya untuk jenis data daftar pelatihan
  const sebutanBaris = fieldDefs.some(f => f.field_key === 'nama_pelatihan') ? 'pelatihan'
    : fieldDefs.some(f => f.field_key === 'judul_kegiatan') ? 'kegiatan' : 'baris'
  const Sebutan = sebutanBaris[0].toUpperCase() + sebutanBaris.slice(1)
  // Data Anggaran memakai "Tambah KRO"; jenis lain "Tambah <sebutan>" / "Isi Data Minggu Ini"
  const labelTambah = jenisData.key === 'data_anggaran' ? 'Tambah KRO' : multiBaris ? `Tambah ${Sebutan}` : 'Isi Data Minggu Ini'
  const [entries, setEntries] = useState([])
  const [entriesTotal, setEntriesTotal] = useState(0)
  const [serverPagedEntries, setServerPagedEntries] = useState(false)
  const [isNihil, setIsNihil] = useState(false)
  const [validation, setValidation] = useState(null)
  const [aggregatedData, setAggregatedData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [loadingPeriods, setLoadingPeriods] = useState(true)
  const [saving, setSaving] = useState(false)

  // Modal states
  const [addEntryModal, setAddEntryModal] = useState(false)
  const [editEntry, setEditEntry] = useState(null)
  // Modal Tambah/Edit satu baris/pelatihan mingguan (menggantikan form inline lama)
  const [barisModalOpen, setBarisModalOpen] = useState(false)
  const [editingBarisKe, setEditingBarisKe] = useState(null)
  const [modalValues, setModalValues] = useState({})
  // Mode langsungBaris: form dibuka sekali setelah data minggu & UPT yang diminta selesai dimuat
  const [dimuatUntuk, setDimuatUntuk] = useState('')
  const [langsungDibuka, setLangsungDibuka] = useState(false)
  const [viewEntry, setViewEntry] = useState(null)
  const [uploadModal, setUploadModal] = useState(false)
  const [mappingData, setMappingData] = useState(null)
  const [importProgress, setImportProgress] = useState(null)
  const [importReport, setImportReport] = useState(null)
  const [formValues, setFormValues] = useState({})
  const [searchEntries, setSearchEntries] = useState('')
  const [monthlyFilters, setMonthlyFilters] = useState({})
  const [currentPage, setCurrentPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const fileRef = useRef()
  // Hapus massal: { kind: 'rekap' | 'entries', count } — data masuk Tempat Sampah
  const [clearDialog, setClearDialog] = useState(null)

  const monthlyFilterFields = useMemo(() => daftarFilterBulanan(fieldDefs), [fieldDefs])
  const hasMonthlyFilter = useMemo(() => Object.values(monthlyFilters).some(Boolean), [monthlyFilters])

  const filteredEntries = useMemo(() => {
    if (serverPagedEntries) return entries
    const q = searchEntries.trim().toLowerCase()
    return entries.filter(e => {
      if (q) {
        const nama = (e.nama || e.data_json?.nama || '').toLowerCase()
        const nik = (e.nik || e.data_json?.nik || '').toLowerCase()
        const jsonStr = JSON.stringify(e.data_json || {}).toLowerCase()
        if (!nama.includes(q) && !nik.includes(q) && !jsonStr.includes(q)) return false
      }
      for (const { key, field } of monthlyFilterFields) {
        const selected = monthlyFilters[key]
        if (!selected) continue
        const val = String(e.data_json?.[field.field_key] ?? '')
        if (key === 'tanggal') {
          if (!tanggalCocok(val, selected)) return false
        } else if (val.trim().toLowerCase() !== selected.trim().toLowerCase()) {
          return false
        }
      }
      return true
    })
  }, [entries, searchEntries, serverPagedEntries, monthlyFilterFields, monthlyFilters])

  const totalEntryCount = serverPagedEntries ? entriesTotal : filteredEntries.length
  const totalPages = Math.max(1, Math.ceil(totalEntryCount / pageSize))

  const paginatedEntries = useMemo(() => {
    if (serverPagedEntries) return entries
    const start = (currentPage - 1) * pageSize
    return filteredEntries.slice(start, start + pageSize)
  }, [entries, filteredEntries, currentPage, pageSize, serverPagedEntries])

  // Admin harus memilih UPT tujuan secara eksplisit sebelum bisa melihat/mengisi
  // data — supaya data tiap UPT tidak tercampur jadi satu tempat yang sama.
  // Akun UPT selalu terkunci ke upt_key miliknya sendiri (tidak bisa diganti).
  const [uptList, setUptList] = useState([])
  const [selectedUptKey, setSelectedUptKey] = useState(initialUptKey || '')

  useEffect(() => {
    db.from('upt_list').select('*').eq('aktif', true).order('label').then(({ data }) => {
      setUptList(data || [])
    })
  }, [])

  // "Semua UPT" untuk bulanan rincian per-orang: satu tabel gabungan + kolom UPT (bisa dilihat & diedit).
  // Untuk mingguan: nilai per-UPT tidak bisa digabung jadi satu form isian, jadi "Semua UPT" di sana HANYA
  // dipakai sebagai target aksi "Kosongkan/Hapus Data Minggu Ini" massal, bukan untuk mengisi/melihat form.
  const supportsAllUpt = (jenisData.level_utama === 'bulan' && jenisData.mode_bulanan === 'rincian') || jenisData.level_utama === 'minggu'
  const isAllUpt = isAdmin && supportsAllUpt && selectedUptKey === 'all'
  const currentUptKey = isAdmin ? selectedUptKey : (uptKey || '')
  const currentUptLabel = isAdmin
    ? (isAllUpt ? `Semua UPT (${uptList.length} Balai)` : (uptList.find(u => u.key === selectedUptKey)?.label || ''))
    : (uptList.find(u => u.key === uptKey)?.label || uptKey || '')
  const uptLabelOf = key => uptList.find(u => u.key === key)?.label || key || '-'
  const needsUptSelection = isAdmin && !selectedUptKey

  useEffect(() => {
    setCurrentPage(1)
  }, [searchEntries, hasMonthlyFilter, activePeriod?.id, currentUptKey])

  // Deadline TIDAK mengunci: UPT tetap boleh mengisi, tetapi datanya ditandai "Terlambat" (merah).
  const pastDeadline = !!activePeriod && !isAdmin && isPeriodLocked(activePeriod.deadline)

  // Cari pasangan Jenis Data jika ada
  const partnerJd = isMonthOnly && jenisData.pasangan_mingguan_id
    ? allJenisData.find(j => j.id === jenisData.pasangan_mingguan_id)
    : null

  useEffect(() => {
    const isMonth = isBulananJenisData(jenisData)
    setActiveLevel(isMonth ? 'bulan' : 'minggu')
    loadPeriods()
  }, [jenisData.id, jenisData.key, jenisData.level_utama])

  useEffect(() => {
    loadFieldDefs()
  }, [jenisData.id, activeLevel])

  useEffect(() => {
    if (activePeriod && jenisData && !needsUptSelection) {
      loadData()
    }
  }, [activePeriod?.id, jenisData.id, activeLevel, currentUptKey, needsUptSelection, currentPage, pageSize, searchEntries, hasMonthlyFilter])

  async function loadPeriods() {
    setLoadingPeriods(true)
    const { data } = await db
      .from('periods')
      .select('*')
      .order('tahun')
      .order('bulan')
      .order('minggu_ke')
      .order('triwulan_ke')

    const allP = sortPeriods(data || [])
    setPeriods(allP)

    const isMonth = isBulananJenisData(jenisData)
    const levelToSet = isMonth ? 'bulan' : 'minggu'
    setActiveLevel(levelToSet)

    const filtered = allP.filter(p => p.level === levelToSet)
    const wanted = initialPeriodId && filtered.find(p => p.id === initialPeriodId)
    setActivePeriod(wanted || pickCurrentPeriod(filtered))
    setLoadingPeriods(false)
  }

  async function loadFieldDefs() {
    // Muat field definitions untuk jenis data saat ini
    const queryLevel = isMonthOnly ? 'bulan' : 'minggu'
    const { data } = await db
      .from('field_definitions')
      .select('*')
      .eq('jenis_data_id', jenisData.id)
      .eq('level', queryLevel)
      .eq('aktif', true)
      .order('urutan')
    setFieldDefs(data || [])

    // Jika memiliki pasangan mingguan, muat juga field pasangan untuk kalkulasi
    if (isMonthOnly && jenisData.pasangan_mingguan_id) {
      const { data: pDefs } = await db
        .from('field_definitions')
        .select('*')
        .eq('jenis_data_id', jenisData.pasangan_mingguan_id)
        .eq('level', 'minggu')
        .eq('aktif', true)
        .order('urutan')
      setPartnerFieldDefs(pDefs || [])
    }
  }

  // Pengajuan edit & hapus yang masih menunggu untuk jenis data & periode ini. Selama menunggu, isi baris tidak berubah
  // dan tetap dihitung di Dashboard; statusnya tampil "Pengajuan Edit" / "Pengajuan Hapus".
  async function loadEditMenunggu(tabel) {
    if (isAllUpt || !(await getFeatures()).permintaanHapus) return {}
    const { data } = await db.from('permintaan_hapus').select('id, aksi, filter_json')
      .eq('status', 'pending').eq('tabel', tabel)
      .eq('jenis_data_id', jenisData.id).eq('period_id', activePeriod.id).eq('upt_key', currentUptKey)
    const col = tabel === 'rekap_nilai' ? 'baris_ke' : 'id'
    const out = {}
    for (const r of data || []) {
      const aksi = r.aksi === 'edit' ? 'edit' : 'hapus'
      for (const k of kunciPermintaan(r, col)) if (out[k] !== 'hapus') out[k] = aksi
    }
    return out
  }
  const pengajuanRekap = barisKe => editMenunggu.rekap[String(barisKe)] || editMenunggu.rekap['*'] || null
  const pengajuanEntri = id => editMenunggu.entri[String(id)] || editMenunggu.entri['*'] || null

  async function muatTarget() {
    if (!TARGET_PESERTA.has(jenisData.key) || isAllUpt) { setTarget(null); return }
    const minggu = periods.filter(p => p.level === 'minggu' && Number(p.tahun) === Number(activePeriod.tahun))
    const idx = minggu.findIndex(p => p.id === activePeriod.id)
    const sampai = idx >= 0 ? minggu.slice(0, idx + 1) : [activePeriod]
    const { data } = await db.from('target_mingguan').select('period_id, target')
      .eq('jenis_data_id', jenisData.id).eq('upt_key', currentUptKey).in('period_id', sampai.map(p => p.id))
    const urut = new Map(sampai.map((p, i) => [p.id, i]))
    const isi = (data || []).filter(r => r.target !== null && r.target !== undefined)
    const ini = isi.find(r => r.period_id === activePeriod.id)
    const lalu = isi.filter(r => r.period_id !== activePeriod.id).sort((a, b) => urut.get(b.period_id) - urut.get(a.period_id))[0]
    setTarget({ ini: ini ? Number(ini.target) : null, lalu: lalu ? { nilai: Number(lalu.target), period: sampai[urut.get(lalu.period_id)] } : null })
    setTargetTeks(ini ? formatAngka(ini.target) : '')
  }

  async function simpanTarget(e) {
    e?.preventDefault()
    const nilai = parseAngka(targetTeks)
    setMenyimpanTarget(true)
    const kunci = q => q.eq('jenis_data_id', jenisData.id).eq('upt_key', currentUptKey).eq('period_id', activePeriod.id)
    const { error } = nilai === null
      ? await kunci(db.from('target_mingguan').delete())
      : await db.from('target_mingguan').upsert(
        { jenis_data_id: jenisData.id, upt_key: currentUptKey, period_id: activePeriod.id, target: nilai },
        { onConflict: 'jenis_data_id,upt_key,period_id' })
    setMenyimpanTarget(false)
    if (error) { notify('Gagal menyimpan target: ' + error.message); return }
    notify(nilai === null ? 'Target minggu ini dikosongkan; Dashboard memakai target minggu sebelumnya.' : 'Target peserta tersimpan.', 'success')
    await muatTarget()
  }

  async function muatStruktur() {
    if (jenisData.key !== 'data_anggaran') { setStruktur([]); setStrukturDimuat(false); return }
    const { data } = await db.from('anggaran_struktur').select('kode_kro, nama_kro, kode_ro, nama_ro, kode_komponen, nama_komponen')
      .eq('upt_key', '*')
    const unique = new Map()
    for (const row of data || []) {
      const key = [row.kode_kro, row.kode_ro, row.kode_komponen].join('|')
      if (!unique.has(key)) unique.set(key, row)
    }
    setStruktur([...unique.values()])
    setStrukturDimuat(true)
  }
  // Daftar Admin tetap menjadi referensi, tetapi KRO/RO/Komponen dapat ditambah dan diubah oleh Balai.
  const pakaiDaftarAdmin = jenisData.key === 'data_anggaran'
  const butuhDaftarAdmin = pakaiDaftarAdmin && !isAdmin && strukturDimuat && struktur.length === 0
  const sama = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase()

  // Minggu terakhir (tahun yang sama, sebelum minggu ini) yang sudah punya isian untuk UPT & jenis data ini
  async function cariMingguLalu() {
    if (!SALIN_MINGGU_LALU.has(jenisData.key) || isAllUpt) return null
    const minggu = periods.filter(p => p.level === 'minggu' && Number(p.tahun) === Number(activePeriod.tahun))
    const idx = minggu.findIndex(p => p.id === activePeriod.id)
    const sebelum = idx > 0 ? minggu.slice(0, idx) : []
    if (!sebelum.length) return null
    let query = db.from('rekap_nilai').select('period_id, baris_ke, field_key, value, value_text')
      .eq('jenis_data_id', jenisData.id).eq('upt_key', currentUptKey).in('period_id', sebelum.map(p => p.id))
    if (jenisData.key === 'pnbp_dan_mp_pnbp') query = query.eq('field_key', 'target_penerimaan_pnbp')
    const { data } = await query
    const sumberData = (data || []).filter(r => jenisData.key !== 'pnbp_dan_mp_pnbp' || (r.value !== null && r.value !== undefined) || (r.value_text !== null && r.value_text !== undefined && r.value_text !== ''))
    if (!sumberData.length) return null
    const urut = new Map(sebelum.map((p, i) => [p.id, i]))
    const terakhir = sumberData.reduce((a, r) => ((urut.get(r.period_id) ?? -1) > (urut.get(a) ?? -1) ? r.period_id : a), sumberData[0].period_id)
    const jumlah = new Set(sumberData.filter(r => r.period_id === terakhir).map(r => r.baris_ke ?? 1)).size
    return { period: sebelum[urut.get(terakhir)], jumlah }
  }

  // Salin semua baris minggu terakhir yang terisi ke minggu ini (baris_ke & isian sama persis). Minggu sebelumnya
  // tidak disentuh; baris salinan minggu ini menunggu persetujuan Admin seperti isian baru.
  // otomatis = dipanggil saat akun UPT membuka minggu kosong (tanpa konfirmasi, popup tetap terbuka).
  async function salinMingguLalu(sumber = mingguLalu, otomatis = false) {
    if (!sumber) return
    if (!otomatis && !await confirmDialog(`Salin data ${formatPeriodLabel(sumber.period)} ke ${formatPeriodLabel(activePeriod)}?\n\n${sumber.jumlah} baris disalin apa adanya. Setelah itu Anda cukup memperbarui angka yang berubah (mis. realisasi). Data ${formatPeriodLabel(sumber.period)} tidak berubah.`, { confirmLabel: 'Salin' })) return
    const mingguLalu = sumber
    setMenyalin(true)
    // Dibaca langsung (bukan dari state) karena salinan otomatis bisa berjalan sebelum state fitur/kolom selesai dimuat
    const { multiBaris: fiturMultiBaris } = await getFeatures()
    const kolom = fieldDefs.length ? new Set(fieldDefs.map(f => f.field_key)) : null
    const { data, error } = await db.from('rekap_nilai').select('baris_ke, field_key, value, value_text')
      .eq('jenis_data_id', jenisData.id).eq('upt_key', currentUptKey).eq('period_id', mingguLalu.period.id)
    let err = error
    const fieldByKey = new Map(fieldDefs.map(field => {
      let formula = field.hitung_dari
      if (typeof formula === 'string') { try { formula = JSON.parse(formula) } catch { formula = [] } }
      return [field.field_key, { ...field, hitung_dari: Array.isArray(formula) ? formula : [] }]
    }))
    const upserts = (data || []).filter(r => !kolom || kolom.has(r.field_key))
      .filter(r => !fieldByKey.get(r.field_key)?.hitung_dari.length)
      .map(r => ({
      jenis_data_id: jenisData.id, upt_key: currentUptKey, period_id: activePeriod.id,
      ...(fiturMultiBaris ? { baris_ke: r.baris_ke ?? 1 } : {}),
      field_key: r.field_key, value: r.value, value_text: r.value_text,
      }))
    if (!err && !upserts.length) err = { message: `tidak ada isian yang bisa disalin dari ${formatPeriodLabel(mingguLalu.period)}` }
    if (!err) {
      const onConflict = fiturMultiBaris ? 'jenis_data_id,upt_key,period_id,baris_ke,field_key' : 'jenis_data_id,upt_key,period_id,field_key'
      err = (await db.from('rekap_nilai').upsert(upserts, { onConflict })).error
    }
    setMenyalin(false)
    if (err) { notify('Gagal menyalin: ' + err.message); return }
    await loadData()
    notify(`${otomatis ? 'Data minggu ini otomatis diisi dari' : `${mingguLalu.jumlah} baris disalin dari`} ${formatPeriodLabel(mingguLalu.period)}. Perbarui angka yang berubah (mis. realisasi) lewat tombol Edit.${isAdmin ? '' : ' Baris minggu ini menunggu persetujuan Admin.'}`, 'success')
  }

  // Data Anggaran berlanjut: akun UPT yang membuka minggu kosong langsung mendapat salinan
  // minggu terakhir yang terisi. Hanya sekali per minggu dalam satu sesi browser, supaya minggu yang sengaja
  // dikosongkan tidak langsung terisi lagi. Admin tetap memakai tombol Salin (tidak menulis atas nama UPT).
  function bolehSalinOtomatis() {
    if (isAdmin || isAllUpt) return false
    const kunci = `salin-otomatis|${jenisData.id}|${currentUptKey}|${activePeriod.id}`
    try {
      if (sessionStorage.getItem(kunci)) return false
      sessionStorage.setItem(kunci, '1')
    } catch { /* sessionStorage tidak tersedia: tetap boleh */ }
    return true
  }

  async function loadData() {
    if (!activePeriod) return
    setLoading(true)

    if (activeLevel === 'bulan' && isMonthOnly) {
      if (jenisData.mode_bulanan === 'agregasi' || jenisData.mode_bulanan === 'upload_file') {
        setEntries([])
        setEntriesTotal(0)
        setServerPagedEntries(false)
        setValidation(null)
        setLoading(false)
        return
      }
      // UPT/UPT terpilih: ambil satu halaman saja. Mode Semua UPT tetap memuat semua untuk aksi duplikat lintas baris.
      let q = db.from('data_entries')
        .select('*')
        .eq('jenis_data_id', jenisData.id)
        .eq('period_id', activePeriod.id)
        .order('created_at')
        .order('id')
      if (!isAllUpt) q = q.eq('upt_key', currentUptKey)
      const useServerPagination = !isAllUpt && !hasMonthlyFilter
      if (useServerPagination) q = q.limit(pageSize).offset((currentPage - 1) * pageSize).withCount().search(searchEntries)
      const [entryResult, entriMenunggu] = await Promise.all([q, loadEditMenunggu('data_entries')])
      const entData = entryResult.data
      const currentEntries = entData || []
      setEntries(currentEntries)
      setEntriesTotal(useServerPagination ? Number(entryResult.count || 0) : currentEntries.length)
      setServerPagedEntries(useServerPagination)
      setEditMenunggu({ rekap: {}, entri: entriMenunggu })

      // Rincian bulanan tidak direkap per minggu; kelengkapan ditampilkan dari data nama bulan aktif.
      setValidation(null)
    } else if (activeLevel === 'minggu') {
      setEntries([])
      setEntriesTotal(0)
      setServerPagedEntries(false)
      if (isAllUpt) {
        // "Semua UPT" di mingguan cuma target aksi massal (Kosongkan/Hapus) — tidak ada form gabungan untuk diisi.
        setSavedSnap({})
        setLateRekap(false)
        setBarisList([{ baris_ke: 1, values: {} }])
      } else {
        // Ambil nilai rekap mingguan
        let q = db.from('rekap_nilai')
          .select('*')
          .eq('jenis_data_id', jenisData.id)
          .eq('period_id', activePeriod.id)
          .eq('upt_key', currentUptKey)
        const [{ data }, rekapMenunggu] = await Promise.all([q, loadEditMenunggu('rekap_nilai')])
        setEditMenunggu({ rekap: rekapMenunggu, entri: {} })
        const snap = {}
        const statusByBaris = {}
        const catatanByBaris = {}
        const terlambatByBaris = {}
        ;(data || []).forEach(r => {
          const b = r.baris_ke ?? 1
          ;(snap[b] ||= {})[r.field_key] = r.value !== null && r.value !== undefined ? r.value : r.value_text
          if (r.status) statusByBaris[b] = r.status // semua field satu baris_ke selalu sinkron (lihat forceOnWrite)
          if (r.catatan_admin) catatanByBaris[b] = r.catatan_admin
          if (r.terlambat) terlambatByBaris[b] = true
        })
        setSavedSnap(snap)
        setLateRekap((data || []).some(r => r.terlambat))
        const list = Object.keys(snap).map(Number).sort((a, b) => a - b).map(b => ({ baris_ke: b, values: { ...snap[b] }, status: statusByBaris[b], catatanAdmin: catatanByBaris[b], terlambat: !!terlambatByBaris[b] }))
        setBarisList(list.length ? list : [{ baris_ke: 1, values: {} }])
        await muatStruktur()
        await muatTarget()
        const lalu = list.length ? null : await cariMingguLalu()
        setMingguLalu(lalu)
        if (lalu && bolehSalinOtomatis()) {
          setLoading(false)
          await salinMingguLalu(lalu, true)
          return
        }
      }
      setDimuatUntuk(`${activePeriod.id}|${currentUptKey}`)
    } else if (activeLevel === 'bulan' || activeLevel === 'triwulan' || activeLevel === 'tahun') {
      await calculateAggregation()
    }

    if (!isAllUpt && currentUptKey && activePeriod?.id) {
      try {
        const { data: nList } = await laporanNihil.list(currentUptKey, activePeriod.id)
        setIsNihil((nList || []).some(n => n.jenis_data_id === jenisData.id))
      } catch {
        setIsNihil(false)
      }
    } else {
      setIsNihil(false)
    }

    setLoading(false)
  }

  async function downloadAllMonthlyEntries() {
    let exportEntries = serverPagedEntries ? entries : filteredEntries
    if (serverPagedEntries) {
      exportEntries = []
      const batchSize = 1000
      for (let offset = 0; offset < entriesTotal; offset += batchSize) {
        let query = db.from('data_entries').select('*')
          .eq('jenis_data_id', jenisData.id).eq('period_id', activePeriod.id)
          .eq('upt_key', currentUptKey).order('created_at').order('id')
          .limit(batchSize).offset(offset)
        const { data, error } = await query
        if (error) { notify('Gagal menyiapkan Excel: ' + error.message); return }
        exportEntries.push(...(data || []))
      }
    }
    exportDataEntries({ entries: exportEntries, fieldDefs, jenisDataJudul: jenisData.judul, periodLabel: formatPeriodLabel(activePeriod), uptKey: isAllUpt ? 'Semua UPT' : currentUptKey, uptLabelOf: isAllUpt ? uptLabelOf : undefined })
  }

  async function laporNihil() {
    if (!await confirmDialog(
      `Laporkan tidak ada kegiatan/pelatihan untuk periode ${formatPeriodLabel(activePeriod)}?\n\nPeriode ini akan otomatis ditandai SELESAI di Monitoring Updating tanpa memasukkan angka 0 yang dapat menurunkan rata-rata atau persentase capaian.`,
      { confirmLabel: 'Ya, Lapor Nihil' }
    )) return

    setLoading(true)
    const { error } = await laporanNihil.simpan({
      upt_key: currentUptKey,
      period_id: activePeriod.id,
      jenis_data_id: jenisData.id,
    })
    setLoading(false)
    if (error) {
      notify('Gagal menyimpan laporan nihil: ' + error.message)
      return
    }
    notify('Laporan nihil berhasil disimpan. Status monitoring tercatat selesai.', 'success')
    await loadData()
    onSaved?.()
  }

  async function batalkanNihil() {
    if (!await confirmDialog(
      'Batalkan status tidak ada kegiatan/pelatihan (nihil) untuk periode ini?',
      { confirmLabel: 'Batalkan Nihil' }
    )) return

    setLoading(true)
    const { error } = await laporanNihil.hapus({
      upt_key: currentUptKey,
      period_id: activePeriod.id,
      jenis_data_id: jenisData.id,
    })
    setLoading(false)
    if (error) {
      notify('Gagal membatalkan laporan nihil: ' + error.message)
      return
    }
    notify('Status laporan nihil telah dibatalkan.', 'success')
    await loadData()
    onSaved?.()
  }

  // Hitung status 4 minggu pasangan mingguan & bandingkan dengan rincian bulan
  async function checkPartnerWeeklyProgress(currentEntries) {
    // Validasi kelengkapan mingguan bersifat per-UPT — tidak berarti saat "Semua UPT" digabung dalam satu tabel.
    if (!jenisData.pasangan_mingguan_id || isAllUpt) {
      setValidation(null)
      return
    }

    const partnerId = jenisData.pasangan_mingguan_id
    // Ambil 4 periode minggu dalam bulan aktif
    const weekPeriods = weeksOfMonth(periods, activePeriod.tahun, activePeriod.bulan)

    if (!weekPeriods.length) {
      setValidation(null)
      return
    }

    const weekIds = weekPeriods.map(p => p.id)
    const { data: partnerRekap } = await db
      .from('rekap_nilai')
      .select('*')
      .eq('jenis_data_id', partnerId)
      .eq('upt_key', currentUptKey)
      .in('period_id', weekIds)

    const rekapList = partnerRekap || []

    // Field angka utama di pasangan (mis. jumlah_peserta)
    const targetField = partnerFieldDefs.find(f => f.tipe === 'angka') || {
      field_key: 'jumlah_peserta',
      label: 'Jumlah Peserta'
    }

    // Hitung minggu mana saja yang sudah ada entri
    const filledWeekIds = new Set()
    let totalMingguan = 0

    weekPeriods.forEach(wp => {
      const match = rekapList.find(r => r.period_id === wp.id && r.field_key === targetField.field_key)
      if (match && match.value !== null && match.value !== undefined) {
        filledWeekIds.add(wp.id)
        totalMingguan += Number(match.value) || 0
      }
    })

    const filledWeeksCount = filledWeekIds.size
    const entriCount = currentEntries.length

    setValidation({
      partnerJudul: partnerJd?.judul || 'Pasangan Mingguan',
      targetFieldLabel: targetField.label,
      filledWeeksCount,
      totalWeeks: weekPeriods.length,
      totalMingguan,
      entriCount,
      selisih: entriCount - totalMingguan,
      isMatch: entriCount === totalMingguan && filledWeeksCount >= weekPeriods.length,
    })
  }

  // Auto-agregasi dari level minggu ke triwulan / tahun
  async function calculateAggregation() {
    let weekPeriods = []
    if (activeLevel === 'bulan') {
      weekPeriods = weeksOfMonth(periods, activePeriod.tahun, activePeriod.bulan)
    } else if (activeLevel === 'triwulan') {
      weekPeriods = weeksOfQuarter(periods, activePeriod.tahun, activePeriod.triwulan_ke)
    } else if (activeLevel === 'tahun') {
      weekPeriods = weeksOfYear(periods, activePeriod.tahun)
    }

    if (!weekPeriods.length) {
      setAggregatedData({ totals: {}, weekRows: [] })
      return
    }

    const weekIds = weekPeriods.map(p => p.id)
    const { data } = await db
      .from('rekap_nilai')
      .select('*')
      .eq('jenis_data_id', jenisData.id)
      .eq('upt_key', currentUptKey)
      .in('period_id', weekIds)

    const rekapRows = data || []
    const totals = {}

    // Rekap tiap kolom angka sesuai cara rekapnya: jumlah / nilai terakhir (kumulatif) / rata-rata / maks.
    fieldDefs.filter(f => f.tipe === 'angka').forEach(f => {
      const perWeek = weekIds.map(id => {
        const rs = rekapRows.filter(r => r.period_id === id && r.field_key === f.field_key && r.value !== null && r.value !== undefined)
        return rs.length ? rs.reduce((acc, r) => acc + Number(r.value), 0) : null
      })
      totals[f.field_key] = applyAgregasi(perWeek, agregasiOf(f)) ?? 0
    })

    // Susun breakdown per minggu
    const weekRows = weekPeriods.map(wp => {
      const rowVals = weekValues(rekapRows.filter(r => r.period_id === wp.id))
      return {
        period: wp,
        values: rowVals,
        hasData: Object.keys(rowVals).length > 0,
      }
    })

    setAggregatedData({ totals, weekRows, totalWeeks: weekPeriods.length })
  }

  // ── Baris/pelatihan mingguan — Tambah/Edit lewat modal (satu baris per aksi), rekap tampil sebagai tabel ──
  const existingBaris = useMemo(() => barisList.filter(b => Object.keys(b.values).length > 0), [barisList])

  function openAddBaris() {
    setKolomKunci([])
    const nextBarisKe = multiBaris
      ? (existingBaris.length ? Math.max(...existingBaris.map(b => b.baris_ke)) + 1 : 1)
      : 1
    setEditingBarisKe(nextBarisKe)
    setModalValues({})
    setBarisModalOpen(true)
  }

  function openEditBaris(baris) {
    // Data Anggaran: saat mengedit (status apa pun), kode & uraian KRO/RO/Komponen yang sudah terisi hanya dilihat;
    // yang diubah cukup Sumber Dana, Pagu, Realisasi. Admin tetap bebas mengoreksi semua kolom.
    setKolomKunci(pakaiDaftarAdmin && !isAdmin ? FIELD_REFERENSI_ANGGARAN : [])
    setEditingBarisKe(baris.baris_ke)
    setModalValues({ ...baris.values })
    setBarisModalOpen(true)
  }
  function closeBarisModal() {
    setBarisModalOpen(false)
    setEditingBarisKe(null)
    setModalValues({})
    if (langsungBaris) onSelesai?.()
  }

  useEffect(() => {
    if (!langsungBaris || langsungDibuka || !fieldDefs.length || dimuatUntuk !== `${initialPeriodId}|${currentUptKey}`) return
    setLangsungDibuka(true)
    const b = langsungBaris !== 'baru' && existingBaris.find(x => x.baris_ke === Number(langsungBaris))
    if (b) mintaEditBaris(b)
    else openAddBaris()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [langsungBaris, langsungDibuka, fieldDefs, dimuatUntuk, initialPeriodId, currentUptKey, existingBaris])

  // Tombol Edit. Baris yang SUDAH disetujui Admin tidak langsung membuka isian (akun UPT): yang muncul adalah
  // popup "Ajukan Edit". Setelah Admin menyetujui permintaan itu, baris kembali jadi Draft (isinya tetap) dan
  // tombol Edit membuka isian seperti biasa. Lihat be/src/modules/permintaan/permintaan-edit.service.ts.
  async function ajukanEdit(kirim, menunggu) {
    if (menunggu === 'hapus') {
      await alertDialog('Pengajuan hapus masih menunggu Admin\n\nBaris ini sedang diajukan untuk dihapus. Tunggu keputusan Admin sebelum mengajukan edit.', { tone: 'info' })
      return
    }
    if (menunggu) {
      await alertDialog('Pengajuan edit masih menunggu Admin\n\nBaris ini bisa diedit setelah Admin menyetujui pengajuan Anda. Sampai saat itu isi datanya tetap seperti semula dan tetap dihitung di Dashboard.', { tone: 'info' })
      return
    }
    const alasan = await promptDialog(
      'Ajukan edit ke Admin?\n\nBaris ini sudah disetujui Admin, jadi perlu izin untuk mengubahnya. Isi data tidak berubah selama menunggu. Setelah disetujui, baris ini menjadi Draft dan bisa Anda edit.',
      { placeholder: 'Alasan edit (opsional)', confirmLabel: 'Ajukan Edit' },
    )
    if (alasan === null) return
    const { error } = await kirim(alasan.trim() || undefined)
    if (error) { notify('Gagal mengajukan edit: ' + error.message); return }
    await loadData()
    await alertDialog(EDIT_TERKIRIM)
  }
  function mintaEditBaris(baris) {
    if (isAdmin || baris.status !== 'disetujui') { openEditBaris(baris); return }
    ajukanEdit(alasan => db.permintaanEdit.ajukanRekap(jenisData.id, activePeriod.id, baris.baris_ke, [], [], alasan), pengajuanRekap(baris.baris_ke))
  }
  function mintaEditEntry(entry) {
    if (isAdmin || entry.status !== 'disetujui') { setEditEntry(entry); setFormValues(entry.data_json || {}); setAddEntryModal(true); return }
    ajukanEdit(alasan => db.permintaanEdit.ajukanEntry(entry.id, undefined, alasan), pengajuanEntri(entry.id))
  }

  // Simpan SATU baris/pelatihan (lewat modal Tambah/Edit). Kolom yang dikosongkan ikut dihapus (masuk Tempat
  // Sampah), jadi mengosongkan kolom benar-benar menghapus nilainya -- .liveEdit() supaya tetap langsung
  // tersimpan (bukan diajukan sbg permintaan) karena ini bagian dari sesi edit, bukan tombol Hapus eksplisit.
  // Baris yang sudah disetujui Admin tidak sampai ke sini untuk akun UPT (lihat mintaEditBaris).
  async function saveBarisModal() {
    setSaving(true)
    const barisKe = editingBarisKe
    const base = { jenis_data_id: jenisData.id, upt_key: currentUptKey, period_id: activePeriod.id }
    const prevValues = savedSnap[barisKe] || {}
    const upserts = []
    const clearedFields = []

    for (const f of fieldsAnggaran) {
      const val = modalValues[f.field_key]
      if (val === '' || val === null || val === undefined) {
        if (prevValues[f.field_key] !== undefined) clearedFields.push(f.field_key)
        continue
      }
      upserts.push({
        ...base,
        ...(features.multiBaris ? { baris_ke: barisKe } : {}),
        field_key: f.field_key,
        value: f.tipe === 'angka' ? Number(val) : null,
        value_text: String(val),
      })
    }

    let error = null
    if (upserts.length) {
      const onConflict = features.multiBaris ? 'jenis_data_id,upt_key,period_id,baris_ke,field_key' : 'jenis_data_id,upt_key,period_id,field_key'
      error = (await db.from('rekap_nilai').upsert(upserts, { onConflict })).error
    }
    if (!error && clearedFields.length) {
      let q = db.from('rekap_nilai').delete().liveEdit()
        .eq('jenis_data_id', jenisData.id).eq('upt_key', currentUptKey).eq('period_id', activePeriod.id).in('field_key', clearedFields)
      if (features.multiBaris) q = q.eq('baris_ke', barisKe)
      error = (await q).error
    }

    setSaving(false)
    if (error) { notify('Gagal menyimpan: ' + error.message); return }
    closeBarisModal()
    await loadData()
    onSaved?.()
  }

  // Baris yang sudah disetujui Admin tidak bisa diedit/dihapus langsung -- server sendiri yang menggerbangnya
  // jadi permintaan hapus (rowApprovalGate); draft/ditolak tetap bebas dihapus langsung. Teks konfirmasi saja
  // yang dibedakan di sini, panggilan API-nya sama persis untuk kedua kasus.
  async function deleteBaris(baris) {
    const isApproved = baris.status === 'disetujui'
    const msg = isApproved
      ? 'Baris ini sudah disetujui Admin.\n\nAjukan hapus ke Admin? Setelah disetujui, Anda bisa memasukkan data baru di posisi ini.'
      : 'Hapus baris ini?\n\nData masuk Tempat Sampah 30 hari dan hanya Admin yang dapat memulihkannya.'
    if (!await confirmDialog(msg, { danger: true, confirmLabel: isApproved ? 'Ajukan hapus' : 'Ya, hapus' })) return
    const { error, pending } = await db.from('rekap_nilai').delete()
      .eq('jenis_data_id', jenisData.id).eq('upt_key', currentUptKey).eq('period_id', activePeriod.id).eq('baris_ke', baris.baris_ke)
    if (error) { notify('Gagal menghapus: ' + error.message); return }
    if (pending) notify(PENDING_MSG)
    await loadData()
    if (isAdmin && !pending) notifyDihapus(`1 ${sebutanBaris.toLowerCase()} · ${keteranganHapus()}`)
  }

  // "Data Anggaran · Minggu ke-2 Oktober 2026 · BPPP Ambon" — isi pemberitahuan setelah Admin menghapus data
  const keteranganHapus = () => [jenisData.judul, formatPeriodLabel(activePeriod), isAllUpt ? 'Semua UPT' : uptLabelOf(currentUptKey)].filter(Boolean).join(' · ')

  // Status & tombol aksi satu baris mingguan — dipakai tabel biasa dan tabel per RO (Data Anggaran)
  function statusBaris(b) {
    const isApproved = b.status === 'disetujui'
    const isRejected = b.status === 'ditolak'
    const pengajuan = pengajuanRekap(b.baris_ke)
    return (
      <div className="flex flex-col gap-1 items-start">
        {pengajuan ? (
          <Badge variant={pengajuan === 'hapus' ? 'danger' : 'warning'}>{pengajuan === 'hapus' ? 'Pengajuan Hapus' : 'Pengajuan Edit'}</Badge>
        ) : (
          <Badge variant={isApproved ? 'success' : isRejected ? 'danger' : 'warning'}>
            {isApproved ? 'Disetujui' : isRejected ? 'Ditolak' : 'Menunggu Persetujuan'}
          </Badge>
        )}
        {b.terlambat && <span className="inline-flex text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">Terlambat</span>}
        {isRejected && b.catatanAdmin && (
          <span className="text-[11px] text-rose-600 dark:text-rose-400 max-w-[180px] truncate" title={b.catatanAdmin}>{b.catatanAdmin}</span>
        )}
      </div>
    )
  }
  function aksiBaris(b) {
    const isApproved = b.status === 'disetujui'
    const editDiajukan = !!pengajuanRekap(b.baris_ke)
    return (
      <span className="inline-flex items-center gap-1">
        <button
          type="button"
          onClick={() => mintaEditBaris(b)}
          className="p-1.5 rounded text-gray-400 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/30 transition-colors"
          title={!isAdmin && isApproved ? (editDiajukan ? 'Permintaan edit menunggu Admin' : 'Ajukan edit ke Admin') : 'Edit'}
        >
          <Edit size={15} />
        </button>
        <button
          type="button"
          onClick={() => deleteBaris(b)}
          className={`p-1.5 rounded transition-colors ${isApproved ? 'text-amber-500 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/30' : 'text-gray-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30'}`}
          title={isApproved ? 'Sudah disetujui — ajukan hapus ke Admin' : 'Hapus'}
        >
          <Trash2 size={15} />
        </button>
      </span>
    )
  }
  // Tombol "+" pada KRO/RO/Komponen: tambah rincian dengan kode (dan nama) tingkat itu & di atasnya sudah terisi
  // Kode & uraian tingkat induknya dikunci (hanya dilihat), mis. + di Komponen mengunci KRO, RO, dan Komponen.
  // Hanya kolom yang sudah berisi: kelompok "Tanpa kode ..." tetap bisa dilengkapi.
  function tambahDiRO(isianAwal, kunci = []) {
    openAddBaris()
    // Mode daftar Admin: awalan kode tingkat bawah ("ABAC.") tidak dipakai, karena kodenya dipilih dari daftar
    const isi = Object.fromEntries(Object.entries(isianAwal || {})
      .filter(([, v]) => v !== undefined && v !== '' && !(pakaiDaftarAdmin && String(v).endsWith('.'))))
    setModalValues(isi)
    setKolomKunci(kunci.filter(k => isi[k] !== undefined))
  }

  async function saveEntry(values) {
    setSaving(true)
    const payload = {
      jenis_data_id: jenisData.id,
      upt_key: currentUptKey,
      period_id: activePeriod.id,
      nama: values.nama || values.nama_pelatihan || null,
      nik: values.nik ? String(values.nik) : null,
      data_json: values,
    }

    // Entri yang sudah disetujui Admin tidak sampai ke sini untuk akun UPT (lihat mintaEditEntry).
    if (editEntry) {
      await db.from('data_entries').update(payload).eq('id', editEntry.id)
    } else {
      await db.from('data_entries').insert(payload)
    }

    setSaving(false)
    setAddEntryModal(false)
    setEditEntry(null)
    setFormValues({})
    loadData()
    // Catatan: onSaved TIDAK dipanggil di sini (beda dengan saveBarisModal/impor Excel) — menyimpan satu baris rincian
    // bukan akhir dari sesi input; popup pemanggil (mis. Input Bulanan) baru menyegarkan rekap saat ditutup.
  }

  async function deleteEntry(id) {
    if (!await confirmDialog('Hapus baris data ini?\n\nData masuk Tempat Sampah 30 hari dan hanya Admin yang dapat memulihkannya.')) return
    const { error, pending } = await db.from('data_entries').delete().eq('id', id)
    if (error) notify('Gagal menghapus: ' + error.message)
    else if (pending) notify(PENDING_MSG)
    await loadData()
    if (isAdmin && !error && !pending) notifyDihapus(`1 baris data · ${keteranganHapus()}`)
  }

  // ── Hapus massal per periode (mingguan: seluruh isian minggu ini; bulanan: seluruh baris bulan ini) ──
  const CLEAR_TABLE = { rekap: 'rekap_nilai', entries: 'data_entries' }

  function clearQuery(kind, builder) {
    let q = builder
      .eq('jenis_data_id', jenisData.id)
      .eq('period_id', activePeriod.id)
    if (!isAllUpt) q = q.eq('upt_key', currentUptKey)
    return q
  }

  // Baris dengan UPT, periode & seluruh isi kolom yang sama persis (mis. akibat unggah/impor dua kali).
  // Baris pertama tiap kelompok dipertahankan, sisanya ditandai duplikat.
  const duplicateEntryIds = useMemo(() => {
    const seen = new Map()
    const dupIds = []
    for (const e of entries) {
      const key = `${e.upt_key}|${e.period_id}|${fieldDefs.map(f => {
        const v = e.data_json?.[f.field_key]
        return v !== undefined && v !== null ? String(v) : ''
      }).join('')}`
      if (seen.has(key)) dupIds.push(e.id)
      else seen.set(key, e.id)
    }
    return dupIds
  }, [entries, fieldDefs])

  async function deleteDuplicates() {
    if (!await confirmDialog(`Hapus ${duplicateEntryIds.length} baris duplikat?\n\nData masuk Tempat Sampah 30 hari dan hanya Admin yang dapat memulihkannya.`)) return
    const jumlah = duplicateEntryIds.length
    const { error, pending } = await db.from('data_entries').delete().in('id', duplicateEntryIds)
    if (error) { notify('Gagal menghapus: ' + error.message); return }
    if (pending) notify(PENDING_MSG)
    await loadData()
    if (isAdmin && !pending) notifyDihapus(`${jumlah} baris duplikat · ${keteranganHapus()}`)
  }

  async function openClear(kind) {
    const { count } = await clearQuery(kind, db.from(CLEAR_TABLE[kind]).select('*', { count: 'exact', head: true }))
    setClearDialog({ kind, count: count || 0 })
  }

  async function confirmClear() {
    const { kind, count } = clearDialog
    const { error, pending } = await clearQuery(kind, db.from(CLEAR_TABLE[kind]).delete())
    if (error) return { error }
    setClearDialog(null)
    if (pending) notify(PENDING_MSG)
    await loadData()
    if (isAdmin && !pending) notifyDihapus(`${kind === 'entries' ? `${count} baris data` : 'Seluruh isian minggu ini'} · ${keteranganHapus()}`)
    return {}
  }

  async function handleFileUpload(e) {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const { headers, rows, barisJudul } = await readExcelFile(file)
      const initialMapping = matchColumns(headers, fieldDefs)
      setMappingData({ headers, rows, initialMapping, barisJudul })
      setUploadModal(true)
    } catch (err) {
      notify('Gagal membaca file: ' + err.message)
    }
    e.target.value = ''
  }

  // ── Upload Excel mingguan (mis. Data Anggaran): tiap baris Excel jadi satu baris minggu terpilih ──
  // Baris dicocokkan dengan baris tersimpan lewat kolom bukan-angka (mis. Kode RO + Nama RO + Sumber Dana): yang sama
  // persis dilewati, yang berbeda diperbarui, sisanya ditambahkan sebagai baris baru. Baris yang sudah disetujui
  // Admin tidak ditimpa (akun UPT); ubah lewat tombol Edit (Ajukan Edit).
  async function imporMingguan(mapping) {
    const kolom = fieldDefs.filter(f => f.tipe !== 'file')
    const identitas = kolom.filter(f => f.tipe !== 'angka')
    const kunci = v => identitas.map(f => String(v[f.field_key] ?? '').trim().toLowerCase()).join('|')
    const { entries: converted } = convertRows(mappingData.rows, mapping, fieldDefs)
    const awal = (mappingData.barisJudul || 1) + 1
    const masalah = []
    const dariExcel = []

    converted.forEach((e, i) => {
      const noBaris = awal + i
      const v = {}
      for (const f of kolom) {
        const raw = e.data_json[f.field_key]
        if (raw === null || raw === undefined || String(raw).trim() === '') continue
        if (f.tipe === 'angka') {
          const n = parseAngka(raw)
          if (n === null) masalah.push(`Baris ${noBaris}: ${f.label} "${raw}" bukan angka (dikosongkan)`)
          else v[f.field_key] = n
        } else if (f.tipe === 'pilihan' && Array.isArray(f.opsi_pilihan) && f.opsi_pilihan.length) {
          const opsi = f.opsi_pilihan.find(o => samaTeks(o, raw))
          if (opsi) v[f.field_key] = opsi
          else masalah.push(`Baris ${noBaris}: ${f.label} "${raw}" tidak ada di pilihan (${f.opsi_pilihan.join(', ')}), dikosongkan`)
        } else {
          v[f.field_key] = String(raw).trim()
        }
      }
      if (!Object.keys(v).length) return // baris kosong
      if (pakaiDaftarAdmin) {
        const cocok = struktur.find(s => sama(s.kode_kro, v.kode_kro) && sama(s.kode_ro, v.kode_ro) && sama(s.kode_komponen, v.kode_komponen))
        if (!cocok) {
          masalah.push(`Baris ${noBaris}: ${[v.kode_kro, v.kode_ro, v.kode_komponen].filter(Boolean).join(' / ') || 'KRO/RO/Komponen'} tidak ada di daftar dari Admin (dilewati)`)
          return
        }
        for (const t of TINGKAT_ANGGARAN) { v[t.kode] = cocok[t.kode]; if (cocok[t.nama]) v[t.nama] = cocok[t.nama]; else delete v[t.nama] }
      }
      const kurang = kolom.filter(f => f.wajib && v[f.field_key] === undefined)
      if (kurang.length) { masalah.push(`Baris ${noBaris}: ${kurang.map(f => f.label).join(', ')} wajib diisi (baris dilewati)`); return }
      dariExcel.push({ noBaris, v })
    })

    if (!dariExcel.length) {
      notify('Tidak ada baris yang bisa diimpor.' + (masalah.length ? `\n\n${masalah.slice(0, 8).join('\n')}` : ''), 'error')
      return
    }

    // Cocokkan dengan baris tersimpan minggu ini
    const tersimpan = new Map(existingBaris.map(b => [kunci(b.values), b]))
    const dipakai = new Set()
    let berikut = existingBaris.length ? Math.max(...existingBaris.map(b => b.baris_ke)) + 1 : 1
    const tulis = [] // { baris_ke, v }
    const hasil = { baru: 0, diperbarui: 0, sama: 0, disetujui: 0 }
    for (const { noBaris, v } of dariExcel) {
      const k = kunci(v)
      if (identitas.length && dipakai.has(k)) {
        masalah.push(`Baris ${noBaris}: ${identitas.map(f => v[f.field_key] || '-').join(' · ')} muncul lebih dari sekali (dilewati)`)
        continue
      }
      dipakai.add(k)
      const lama = multiBaris ? (identitas.length ? tersimpan.get(k) : null) : existingBaris[0]
      if (!multiBaris && tulis.length) { masalah.push(`Baris ${noBaris}: jenis data ini hanya satu baris per minggu (dilewati)`); continue }
      if (!lama) { tulis.push({ baris_ke: multiBaris ? berikut++ : 1, v }); hasil.baru++; continue }
      const berubah = kolom.some(f => {
        const a = lama.values[f.field_key]
        const b = v[f.field_key]
        if (b === undefined) return false // kolom kosong di Excel tidak menghapus isian tersimpan
        return f.tipe === 'angka' ? Number(a) !== Number(b) : !samaTeks(a, b)
      })
      if (!berubah) { hasil.sama++; continue }
      if (lama.status === 'disetujui' && !isAdmin) { hasil.disetujui++; continue }
      tulis.push({ baris_ke: lama.baris_ke, v })
      hasil.diperbarui++
    }

    const ringkas = [
      hasil.baru && `${hasil.baru} baris baru`,
      hasil.diperbarui && `${hasil.diperbarui} baris diperbarui`,
      hasil.sama && `${hasil.sama} baris sama (dilewati)`,
      hasil.disetujui && `${hasil.disetujui} baris sudah disetujui Admin tidak diubah (pakai tombol Edit untuk mengajukan perubahan)`,
    ].filter(Boolean)
    const catatan = masalah.length ? `\n\nPerlu dicek:\n${masalah.slice(0, 10).join('\n')}${masalah.length > 10 ? `\n…dan ${masalah.length - 10} lainnya` : ''}` : ''
    if (!tulis.length) {
      notify(`Tidak ada perubahan: ${ringkas.join(', ') || 'semua baris dilewati'}.${catatan}`, 'info')
      setUploadModal(false)
      setMappingData(null)
      return
    }
    if (!await confirmDialog(`Simpan hasil impor ke ${formatPeriodLabel(activePeriod)}?\n\n${ringkas.join(', ')}.${catatan}`, { confirmLabel: 'Simpan' })) return

    setSaving(true)
    const upserts = tulis.flatMap(({ baris_ke, v }) => Object.entries(v).map(([field_key, val]) => {
      const f = kolom.find(x => x.field_key === field_key)
      return {
        jenis_data_id: jenisData.id, upt_key: currentUptKey, period_id: activePeriod.id,
        ...(features.multiBaris ? { baris_ke } : {}),
        field_key,
        value: f.tipe === 'angka' ? Number(val) : null,
        value_text: String(val),
      }
    }))
    const onConflict = features.multiBaris ? 'jenis_data_id,upt_key,period_id,baris_ke,field_key' : 'jenis_data_id,upt_key,period_id,field_key'
    const { error } = await db.from('rekap_nilai').upsert(upserts, { onConflict })
    setSaving(false)
    if (error) { notify('Impor gagal: ' + error.message); return }
    setUploadModal(false)
    setMappingData(null)
    await loadData()
    onSaved?.()
    const menunggu = isAdmin ? '' : ' Baris baru/diperbarui menunggu persetujuan Admin.'
    notify(`Impor selesai: ${ringkas.join(', ')}.${menunggu}`, 'success')
  }

  async function handleImportConfirm(mapping) {
    if (!mappingData) return
    if (activeLevel === 'minggu') return imporMingguan(mapping)
    const check = validasiSemuaBarisExcel(mappingData.rows, mapping, fieldDefs, (mappingData.barisJudul || 1) + 1)
    if (check.invalidRowCount > 0) {
      notify(`Terdapat ${check.invalidRowCount} baris dengan format tidak sesuai ketentuan (ditandai highlight merah). Perbaiki file Excel terlebih dahulu.`, 'error')
      return
    }
    setSaving(true)
    const { entries: converted, extraKeys } = convertRows(mappingData.rows, mapping, fieldDefs)
    const dataRows = []
    const emptyRows = []
    const firstExcelRow = (mappingData.barisJudul || 1) + 1
    const hasValue = value => value !== null && value !== undefined && String(value).trim() !== ''

    converted.forEach((entry, index) => {
      const hasMappedValue = Object.values(entry.data_json || {}).some(hasValue)
      const hasExtraValue = Object.values(entry.data_ekstra || {}).some(hasValue)
      if (!hasMappedValue && !hasExtraValue) {
        emptyRows.push(firstExcelRow + index)
        return
      }
      dataRows.push({ ...entry, excelRow: firstExcelRow + index })
    })

    const nikRows = new Map()
    const numericNikRows = dataRows
      .filter(row => typeof row.nikRaw === 'number' && String(Math.trunc(row.nikRaw)).replace(/\D/g, '').length >= 15)
      .map(row => row.excelRow)
    for (const row of dataRows) {
      const nik = String(row.nik || '').replace(/\D/g, '')
      if (!nik) continue
      const group = nikRows.get(nik) || { nik: String(row.nik).trim(), rows: [] }
      group.rows.push(row.excelRow)
      nikRows.set(nik, group)
    }
    const duplicateGroups = [...nikRows.values()].filter(group => group.rows.length > 1)

    // Pertahankan baris dengan identitas sama dalam satu request supaya NIK berulang tidak tertimpa di batch berikutnya.
    const groups = new Map()
    dataRows.forEach((row, index) => {
      const nik = String(row.nik || '').trim().toLowerCase()
      const nama = String(row.nama || row.data_json?.nama || '').trim().replace(/\s+/g, ' ').toLowerCase()
      const key = nik ? `nik:${nik}` : nama ? `nama:${nama}` : `baris:${row.excelRow}:${index}`
      groups.set(key, [...(groups.get(key) || []), row])
    })
    const batches = []
    let batch = []
    for (const group of groups.values()) {
      if (batch.length && batch.length + group.length > 1000) {
        batches.push(batch)
        batch = []
      }
      for (let i = 0; i < group.length; i += 1000) {
        const part = group.slice(i, i + 1000)
        if (part.length === 1000) batches.push(part)
        else batch.push(...part)
      }
    }
    if (batch.length) batches.push(batch)

    const totals = { baru: 0, diperbarui: 0, sama: 0, dilewatiDisetujui: 0, processed: 0 }
    const failedBatches = []
    let completedRows = 0
    let connectionLost = false
    setImportProgress({ done: 0, total: dataRows.length })

    const processBatch = async (items, depth = 0) => {
      const body = {
        jenis_data_id: jenisData.id,
        upt_key: currentUptKey,
        period_id: activePeriod.id,
        rows: items.map(({ nama, nik, data_json, data_ekstra }) => ({ nama, nik: nik || null, data_json, data_ekstra })),
      }
      const { data: result, error } = await db.imporRincian(body)
      if (error) {
        const canSplit = items.length > 1 && depth < 12 && [400, 409, 413].includes(error.status)
        if (canSplit) {
          const middle = Math.ceil(items.length / 2)
          await processBatch(items.slice(0, middle), depth + 1)
          await processBatch(items.slice(middle), depth + 1)
          return
        }
        failedBatches.push({ rows: items.map(item => item.excelRow), message: error.message })
        completedRows += items.length
        setImportProgress({ done: completedRows, total: dataRows.length })
        if (!error.status) connectionLost = true
        return
      }
      totals.baru += Number(result.baru || 0)
      totals.diperbarui += Number(result.diperbarui || 0)
      totals.sama += Number(result.sama || 0)
      totals.dilewatiDisetujui += Number(result.dilewatiDisetujui || 0)
      totals.processed += items.length
      completedRows += items.length
      setImportProgress({ done: completedRows, total: dataRows.length })
    }

    try {
      for (let index = 0; index < batches.length; index++) {
        if (connectionLost) {
          const remaining = batches.slice(index).flat()
          if (remaining.length) failedBatches.push({ rows: remaining.map(item => item.excelRow), message: 'Belum dikirim karena koneksi ke server terputus.' })
          break
        }
        await processBatch(batches[index])
      }

      if (extraKeys.length > 0) {
        await db.from('audit_log').insert({ actor_upt_key: currentUptKey, action: 'import_kolom_tidak_dikenal', detail: { jenis_data_id: jenisData.id, kolom: extraKeys } })
      }

      const menunggu = !isAdmin && (totals.baru || totals.diperbarui) ? 'Baris baru dan diperbarui menunggu persetujuan Admin.' : ''
      setImportReport({
        total: converted.length,
        processed: totals.processed,
        baru: totals.baru,
        diperbarui: totals.diperbarui,
        sama: totals.sama,
        dilewatiDisetujui: totals.dilewatiDisetujui,
        emptyRows,
        duplicateGroups,
        numericNikRows,
        failedBatches,
        extraKeys,
        menunggu,
      })
      setUploadModal(false)
      setMappingData(null)
    } catch (err) {
      notify('Impor terhenti: ' + (err?.message || 'terjadi kesalahan tak terduga'))
    } finally {
      setSaving(false)
    }
  }

  async function closeImportReport() {
    setImportReport(null)
    setImportProgress(null)
    await loadData()
    onSaved?.()
  }

  const instructorRoster = jenisData.key === 'data_instruktur_dan_widyaiswara'
  const copyPreviousMonthAllowed = instructorRoster || jenisData.key === 'data_belanja_modal'
  const rosterAktif = entries.filter(e => (e.data_json?.status_balai || 'Aktif') !== 'Keluar')
  const previousMonth = instructorRoster && activePeriod ? sortPeriods(periods.filter(p => p.level === 'bulan' &&
    (Number(p.tahun) < Number(activePeriod.tahun) || (Number(p.tahun) === Number(activePeriod.tahun) && Number(p.bulan) < Number(activePeriod.bulan))))).at(-1) : null
  async function salinBulanSebelumnya() {
    if (!previousMonth || !currentUptKey) return
    setMenyalin(true)
    const { data: oldRows, error } = await db.from('data_entries').select('*')
      .eq('jenis_data_id', jenisData.id).eq('upt_key', currentUptKey).eq('period_id', previousMonth.id).order('created_at')
    if (error) { setMenyalin(false); notify(`Gagal memuat roster bulan lalu: ${error.message}`); return }
    const identity = row => {
      const v = row.data_json || {}
      if (jenisData.key === 'data_belanja_modal') return `item:${String(v.judul_kegiatan || row.nama || '').trim().toLowerCase()}|${String(v.sumber_dana || '').trim().toLowerCase()}`
      const nip = String(v.nip || '').trim()
      return nip ? `nip:${nip.toLowerCase()}` : [row.nama || v.nama, v.jenis_kelamin, v.jenis_instruktur_wi, v.jenjang_jabatan, v.berdasarkan_keahlian, v.pendidikan]
        .map(x => String(x || '').trim().toLowerCase()).join('|')
    }
    const known = new Set(entries.map(identity))
    const missing = []
    for (const row of oldRows || []) {
      const key = identity(row)
      if (!known.has(key)) { known.add(key); missing.push(row) }
    }
    if (!missing.length) {
      setMenyalin(false)
      notify('Semua rincian dari bulan lalu sudah ada pada periode ini.', 'success')
      return
    }
    const payload = missing.map(row => ({
      jenis_data_id: jenisData.id, upt_key: currentUptKey, period_id: activePeriod.id,
      nama: row.nama || row.data_json?.nama || null, nik: null,
      data_json: { ...(row.data_json || {}), status_balai: row.data_json?.status_balai || 'Aktif' },
    }))
    const { error: insertError } = await db.from('data_entries').insert(payload)
    setMenyalin(false)
    if (insertError) { notify(`Gagal menyalin roster: ${insertError.message}`); return }
    notify(`${missing.length} baris disalin dari ${formatPeriodLabel(previousMonth)}. Bulan sebelumnya tetap tersimpan.`, 'success')
    await loadData()
  }

  function handleLevelChange(level) {
    setActiveLevel(level)
    const levelPeriods = sortPeriods(periods.filter(p => p.level === level))
    setActivePeriod(pickCurrentPeriod(levelPeriods))
  }

  // Kode & nama KRO/RO/Komponen yang sudah ada minggu ini muncul sebagai saran saat mengetik, supaya rincian masuk
  // ke kelompok yang sama
  const fieldsAnggaran = useMemo(() => jenisData.key === 'data_anggaran' ? fieldDefs.filter(f => !FIELD_ANGGARAN_MP.has(f.field_key)) : fieldDefs, [fieldDefs, jenisData.key])
  const fieldsModal = useMemo(() => {
    if (!punyaKodeRO(fieldsAnggaran)) return fieldsAnggaran
    const saranOf = key => [...new Set(existingBaris.map(b => String(b.values[key] ?? '').trim()).filter(Boolean))]
    if (pakaiDaftarAdmin) {
      const unik = arr => [...new Set(arr.filter(Boolean))]
      const label = (kode, nama) => (nama ? `${kode} — ${nama}` : kode)
      const roPerKro = {}
      const kmpPerRo = {}
      const subkmpPerKmp = {}
      const opsiLabel = {}
      for (const s of struktur) {
        ;(roPerKro[s.kode_kro] ||= []).push(s.kode_ro)
        ;(kmpPerRo[s.kode_ro] ||= []).push(s.kode_komponen)
        if (s.kode_sub_komponen) {
          ;(subkmpPerKmp[s.kode_komponen] ||= []).push(s.kode_sub_komponen)
          opsiLabel[s.kode_sub_komponen] = label(s.kode_sub_komponen, s.nama_sub_komponen)
        }
        opsiLabel[s.kode_kro] = label(s.kode_kro, s.nama_kro)
        opsiLabel[s.kode_ro] = label(s.kode_ro, s.nama_ro)
        opsiLabel[s.kode_komponen] = label(s.kode_komponen, s.nama_komponen)
      }
      const bersyarat = (dep, peta) => ({ depends_on: dep, options: Object.fromEntries(Object.entries(peta).map(([k, v]) => [k, unik(v)])) })
      return fieldsAnggaran.map(f => {
        const kunci = kolomKunci.includes(f.field_key)
        if (f.field_key === 'kode_kro') return { ...f, tipe: 'pilihan', opsi_pilihan: unik(struktur.map(s => s.kode_kro)), opsiLabel, kunci }
        if (f.field_key === 'kode_ro') return { ...f, tipe: 'pilihan', opsi_pilihan: [], opsi_bersyarat: bersyarat('kode_kro', roPerKro), opsiLabel, kunci }
        if (f.field_key === 'kode_komponen') return { ...f, tipe: 'pilihan', opsi_pilihan: [], opsi_bersyarat: bersyarat('kode_ro', kmpPerRo), opsiLabel, kunci }
        if (f.field_key === 'kode_sub_komponen') return { ...f, tipe: 'pilihan', opsi_pilihan: [], opsi_bersyarat: bersyarat('kode_komponen', subkmpPerKmp), opsiLabel, kunci }
        if (KOLOM_TINGKAT.includes(f.field_key)) return { ...f, kunci: true } // uraian mengikuti daftar Admin
        return f
      })
    }
    return fieldsAnggaran.map(f => (KOLOM_TINGKAT.includes(f.field_key)
      ? { ...f, saran: saranOf(f.field_key), kunci: kolomKunci.includes(f.field_key) }
      : f))
  }, [fieldsAnggaran, existingBaris, kolomKunci, pakaiDaftarAdmin, struktur])

  // Pilih kode dari daftar Admin -> uraiannya ikut terisi; tingkat di bawahnya dikosongkan bila induknya berganti
  function ubahModal(key, val) {
    setModalValues(v => {
      const next = { ...v, [key]: val }
      if (!pakaiDaftarAdmin) return next
      const idx = TINGKAT_ANGGARAN.findIndex(t => t.kode === key)
      if (idx < 0) return next
      const t = TINGKAT_ANGGARAN[idx]
      const cocok = struktur.find(s => sama(s[t.kode], val))
      next[t.nama] = cocok?.[t.nama] || null
      for (const bawah of TINGKAT_ANGGARAN.slice(idx + 1)) { next[bawah.kode] = null; next[bawah.nama] = null }
      return next
    })
  }

  const barisModal = (
    <Modal
      open={barisModalOpen}
      onClose={closeBarisModal}
      title={`${existingBaris.some(b => b.baris_ke === editingBarisKe) ? (multiBaris ? `Edit ${Sebutan}` : 'Edit Data Minggu Ini') : labelTambah}${activePeriod ? ` — ${formatPeriodLabel(activePeriod)}` : ''}${langsungBaris ? ` · ${jenisData.judul} · ${currentUptLabel}` : ''}`}
      maxWidth="max-w-3xl"
    >
      <DynamicForm
        level="minggu"
        fields={fieldsModal}
        values={modalValues}
        onChange={ubahModal}
        disabled={false}
        onSubmit={(e) => { e.preventDefault(); saveBarisModal() }}
        loading={saving}
        jenisDataId={jenisData.id}
        uptKey={currentUptKey}
      />
      <HasilHitung jenisKey={jenisData.key} values={modalValues} />
    </Modal>
  )

  const dataActionBar = !needsUptSelection && activePeriod && (activeLevel === 'minggu' || (isMonthOnly && activeLevel === 'bulan' && !['agregasi', 'upload_file'].includes(jenisData.mode_bulanan))) ? (
    <div className="card p-3 flex items-center justify-between gap-3 flex-wrap border border-gray-200 dark:border-gray-700">
      <p className="text-xs font-medium text-gray-500 dark:text-gray-400">Aksi data · {formatPeriodLabel(activePeriod)}</p>
      <div className="flex items-center gap-2 flex-wrap">
        {activeLevel === 'minggu' ? (
          <>
            {(isAllUpt || Object.keys(savedSnap).length > 0) && (
              <button type="button" onClick={() => openClear('rekap')} className="btn-secondary text-xs text-rose-600 dark:text-rose-400 border-rose-200 dark:border-rose-900/60 hover:bg-rose-50 dark:hover:bg-rose-950/30">
                <Trash2 size={14} /> Kosongkan Data Minggu Ini{isAllUpt ? ' (Semua UPT)' : ''}
              </button>
            )}
            {!isAllUpt && IMPOR_EXCEL_MINGGUAN.has(jenisData.key) && (
              <>
                <button type="button" onClick={() => generateTemplateExcel({ fieldDefs, jenisDataJudul: jenisData.judul, format: 'xlsx' })} className="btn-secondary text-xs text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-900/60 hover:bg-blue-50 dark:hover:bg-blue-950/40">
                  <FileSpreadsheet size={14} /> Template Excel
                </button>
                <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleFileUpload} />
                <button type="button" onClick={() => fileRef.current?.click()} className="btn-secondary text-xs"><Upload size={14} /> Upload Excel</button>
              </>
            )}
            {!isAllUpt && (multiBaris || existingBaris.length === 0) && (
              <button type="button" onClick={openAddBaris} disabled={butuhDaftarAdmin} className="btn-primary text-xs"><Plus size={14} /> {labelTambah}</button>
            )}
            {!isAllUpt && existingBaris.length === 0 && !isNihil && (
              <button type="button" onClick={laporNihil} className="btn-secondary text-xs border-sky-300 dark:border-sky-800 text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/40" title="Laporkan tidak ada pelatihan / kegiatan minggu ini">
                <CheckCircle2 size={14} /> Tidak Ada Pelatihan (Nihil)
              </button>
            )}
            {!isAllUpt && isNihil && (
              <button type="button" onClick={batalkanNihil} className="btn-secondary text-xs border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40" title="Batalkan status nihil untuk periode ini">
                <X size={14} /> Batalkan Nihil
              </button>
            )}
            {!isAllUpt && (
              <button type="button" onClick={() => exportRekapNilai({ rekapData: barisList.filter(b => Object.keys(b.values).length).map(b => ({ upt_key: currentUptKey, values: b.values })), fieldDefs, jenisDataJudul: jenisData.judul, periodLabel: formatPeriodLabel(activePeriod) })} className="btn-secondary text-xs">
                <Download size={14} /> Download Excel Mingguan
              </button>
            )}
          </>
        ) : (
          <>
            {copyPreviousMonthAllowed && !isAllUpt && previousMonth && (
              <button type="button" onClick={salinBulanSebelumnya} disabled={menyalin} className="btn-secondary text-xs"><Copy size={14} /> {menyalin ? 'Menyalin…' : 'Salin dari Bulan Sebelumnya'}</button>
            )}
            <button type="button" onClick={() => generateTemplateExcel({ fieldDefs, jenisDataJudul: jenisData.judul, format: 'xlsx' })} className="btn-secondary text-xs text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-900/60 hover:bg-blue-50 dark:hover:bg-blue-950/40">
              <FileSpreadsheet size={14} /> Template Excel
            </button>
            {!isAllUpt && (
              <>
                <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleFileUpload} />
                <button type="button" onClick={() => fileRef.current?.click()} className="btn-secondary text-xs"><Upload size={14} /> Upload Excel</button>
                {!jenisData.mode_upload_saja && <button type="button" onClick={() => { setEditEntry(null); setFormValues({}); setAddEntryModal(true) }} className="btn-primary text-xs"><Plus size={14} /> Tambah Baris</button>}
              </>
            )}
            {isAllUpt && duplicateEntryIds.length > 0 && <button type="button" onClick={deleteDuplicates} className="btn-secondary text-xs !text-amber-700 dark:!text-amber-400"><Copy size={14} /> Hapus {duplicateEntryIds.length} Duplikat</button>}
            {totalEntryCount > 0 && <button type="button" onClick={() => openClear('entries')} className="btn-secondary text-xs text-rose-600 dark:text-rose-400 border-rose-200 dark:border-rose-900/60 hover:bg-rose-50 dark:hover:bg-rose-950/30"><Trash2 size={14} /> Hapus Semua Data Bulan Ini{isAllUpt ? ' (Semua UPT)' : ''}</button>}
            <button type="button" onClick={downloadAllMonthlyEntries} className="btn-secondary text-xs">
              <Download size={14} /> Download Excel
            </button>
          </>
        )}
      </div>
    </div>
  ) : null

  // Mode Edit langsung dari tabel rekap: hanya form satu baris, tanpa halaman input
  if (langsungBaris) {
    return barisModalOpen ? barisModal : (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30">
        <div className="rounded-2xl bg-white dark:bg-gray-900 px-8 py-6 shadow-xl">
          <KkpLoading className="py-2" label="Memuat formulir…" />
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {isAdmin && jenisData.key === 'data_anggaran' && (
        <div className="flex justify-end">
          <button type="button" onClick={() => setKelolaStruktur(true)} className="btn-secondary text-xs"><Layers size={14} /> Kelola Katalog KRO Bersama</button>
        </div>
      )}
      {/* Period Selector */}
      <div className="card p-4 shadow-sm border border-gray-100 dark:border-gray-800">
        <PeriodSelector
          level={activeLevel}
          onLevelChange={handleLevelChange}
          period={activePeriod}
          onPeriodChange={setActivePeriod}
          availablePeriods={periods}
          allowedLevels={allowedLevels}
        />
      </div>

      {/* Pilih UPT — wajib untuk Admin, terkunci ke akun sendiri untuk UPT */ }
      <div className="card p-4 shadow-sm border border-gray-100 dark:border-gray-800">
        <div className="flex items-center gap-3 flex-wrap">
          <span className="p-2 rounded-lg bg-blue-100 dark:bg-blue-900/50 text-blue-600 dark:text-blue-400 flex-shrink-0">
            <Building2 size={16} />
          </span>
          {isAdmin ? (
            <div className="flex-1 min-w-[220px]">
              <label className="form-label mb-1">Pilih UPT/Balai</label>
              <select
                value={selectedUptKey}
                onChange={e => setSelectedUptKey(e.target.value)}
                className="form-select max-w-xs"
              >
                <option value="">- Pilih UPT -</option>
                {supportsAllUpt && <option value="all">Semua UPT ({uptList.length} Balai)</option>}
                {uptList.map(u => (
                  <option key={u.key} value={u.key}>{u.label}</option>
                ))}
              </select>
            </div>
          ) : (
            <div>
              <p className="text-xs text-gray-400 uppercase tracking-wide font-semibold">UPT/Balai</p>
              <p className="text-sm font-semibold text-gray-900 dark:text-white">{currentUptLabel}</p>
            </div>
          )}
        </div>
      </div>

      {dataActionBar}

      {needsUptSelection ? (
        <div className="card p-8 text-center text-gray-400 dark:text-gray-500">
          <Building2 size={32} className="mx-auto mb-3 opacity-30" />
          <p className="text-sm font-medium text-gray-600 dark:text-gray-400">Pilih UPT/Balai dulu di atas untuk melihat atau mengisi datanya.</p>
        </div>
      ) : (
      <>
      {/* Locked Banner */}
      {pastDeadline && (
        <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 rounded-xl p-4 flex items-center gap-3">
          <div>
            <p className="font-semibold text-rose-800 dark:text-rose-300 text-sm">Lewat Deadline — data tetap bisa diisi</p>
            <p className="text-xs text-rose-600 dark:text-rose-400">Deadline periode ini {formatTanggal(activePeriod.deadline)}. Data yang Anda simpan sekarang akan ditandai <strong>Terlambat</strong> (merah) dan terlihat oleh Admin.</p>
          </div>
        </div>
      )}

      {/* BANNER 4 MINGGU & VALIDASI PASANGAN (Sesuai Koreksi Bagian C) */}
      {isMonthOnly && validation && (
        <div className="space-y-2">
          {/* Banner Kelengkapan 4 Minggu */}
          {validation.filledWeeksCount >= validation.totalWeeks ? (
            <div className="bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-300 dark:border-emerald-800 rounded-xl p-3.5 flex items-center gap-3 text-emerald-800 dark:text-emerald-200">
              <span className="flex items-center justify-center w-8 h-8 rounded-full bg-emerald-100 dark:bg-emerald-900/50 text-emerald-600 dark:text-emerald-400 flex-shrink-0">
                <CheckCircle2 size={20} />
              </span>
              <div className="flex-1 text-sm">
                <p className="font-semibold">
                  4 minggu sudah lengkap, total {validation.totalMingguan} {validation.targetFieldLabel.toLowerCase()}
                </p>
                <p className="text-xs text-emerald-700 dark:text-emerald-300">
                  Lengkapi rincian nama ({validation.entriCount} terisi saat ini) untuk mencocokkan dengan data mingguan <strong>{validation.partnerJudul}</strong>.
                </p>
              </div>
            </div>
          ) : (
            <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 rounded-xl p-3.5 flex items-center gap-3 text-amber-800 dark:text-amber-200">
              <span className="flex items-center justify-center w-8 h-8 rounded-full bg-amber-100 dark:bg-amber-900/50 text-amber-600 dark:text-amber-400 flex-shrink-0">
                <AlertTriangle size={20} />
              </span>
              <div className="flex-1 text-sm">
                <p className="font-semibold">
                  Baru {validation.filledWeeksCount} dari {validation.totalWeeks} minggu terisi, total sementara {validation.totalMingguan} {validation.targetFieldLabel.toLowerCase()}
                </p>
                <p className="text-xs text-amber-700 dark:text-amber-300">
                  Data mingguan pasangan <strong>{validation.partnerJudul}</strong> belum lengkap di bulan ini. Anda tetap dapat mencicil input rincian nama kapan saja.
                </p>
              </div>
            </div>
          )}

          {/* Badge Validasi Kesesuaian (Non-Blocking) */}
          <div className={`flex items-center justify-between px-4 py-2.5 rounded-lg text-xs font-medium border ${
            validation.entriCount === validation.totalMingguan
              ? 'bg-emerald-100/60 dark:bg-emerald-900/30 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
              : 'bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-800'
          }`}>
            <div className="flex items-center gap-2">
              {validation.entriCount === validation.totalMingguan ? (
                <>
                  <CheckCircle2 size={15} className="text-emerald-600 dark:text-emerald-400" />
                  <span>
                    <strong>Cocok:</strong> Total rincian bulan ({validation.entriCount} baris) sama persis dengan total mingguan ({validation.totalMingguan}).
                  </span>
                </>
              ) : (
                <>
                  <AlertCircle size={15} className="text-rose-600 dark:text-rose-400" />
                  <span>
                    <strong>Ada Selisih ({Math.abs(validation.selisih)} baris):</strong> Rincian Bulan = {validation.entriCount} baris, Total Mingguan = {validation.totalMingguan}.
                    <span className="text-gray-500 dark:text-gray-400 ml-1">(Peringatan validasi, tidak menghalangi simpan)</span>
                  </span>
                </>
              )}
            </div>
            <span className="font-bold text-xs uppercase px-2 py-0.5 rounded bg-white/70 dark:bg-gray-800/70">
              {validation.entriCount === validation.totalMingguan ? 'Valid' : 'Perlu Dicocokkan'}
            </span>
          </div>
        </div>
      )}

      {/* KONTEN BERDASARKAN LEVEL */}
      {loadingPeriods ? (
        <KkpLoading className="py-16" label="Memuat periode data…" />
      ) : !activePeriod ? (
        <div className="card p-10 text-center text-gray-400 dark:text-gray-500">
          <Calendar size={36} className="mx-auto mb-3 opacity-30" />
          <p className="text-sm font-medium text-gray-600 dark:text-gray-400">Tidak ada periode yang tersedia.</p>
          <p className="text-xs text-gray-400 mt-1">Hubungi Admin untuk membuat periode data.</p>
        </div>
      ) : activePeriod ? (
        activeLevel === 'bulan' && isMonthOnly ? (
          jenisData.mode_bulanan === 'agregasi' ? (
            <BulanAgregatView
              jenisData={jenisData}
              partnerJd={partnerJd}
              activePeriod={activePeriod}
              allPeriods={periods}
              currentUptKey={currentUptKey}
              currentUptLabel={currentUptLabel}
            />
          ) : jenisData.mode_bulanan === 'upload_file' ? (
            <BulanUploadView
              jenisData={jenisData}
              activePeriod={activePeriod}
              currentUptKey={currentUptKey}
              currentUptLabel={currentUptLabel}
              isAdmin={isAdmin}
            />
          ) : (
          /* ======================================================== */
          /* ===== LEVEL BULAN — DATA DETAIL PER BARIS RINCIAN ====== */
          /* ======================================================== */
          <div className="card shadow-sm border border-gray-100 dark:border-gray-800">
            <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700 flex-wrap gap-3">
              <div>
                <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                  <span>{jenisData.judul}</span>
                  <span className="badge-neutral text-[10px] uppercase">{jenisData.key === 'data_belanja_modal' ? 'Rincian Keuangan' : instructorRoster || ['masyarakat', 'aparatur', 'lulusan_dudika'].includes(jenisData.key) ? 'Data per Nama' : 'Rincian Bulanan'}</span>
                  {currentUptLabel && <span className="badge-blue text-[10px]">{currentUptLabel}</span>}
                </h3>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {totalEntryCount.toLocaleString('id-ID')} baris data terdaftar pada {formatPeriodLabel(activePeriod)}
                </p>
              </div>

            </div>

            {instructorRoster && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 border-b border-gray-100 dark:border-gray-800">
                {[
                  ['Total', rosterAktif.length],
                  ['Instruktur', rosterAktif.filter(e => String(e.data_json?.jenis_instruktur_wi || e.data_json?.jabatan || '').toLowerCase().includes('instruktur')).length],
                  ['Widyaiswara', rosterAktif.filter(e => String(e.data_json?.jenis_instruktur_wi || e.data_json?.jabatan || '').toLowerCase().includes('widyaiswara')).length],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-lg border border-gray-200 dark:border-gray-700 px-4 py-3">
                    <p className="text-xs text-gray-500 dark:text-gray-400">{label}</p>
                    <p className="text-2xl font-semibold text-gray-900 dark:text-white tabular-nums">{value.toLocaleString('id-ID')} <span className="text-xs font-normal text-gray-500">orang</span></p>
                  </div>
                ))}
              </div>
            )}

            {/* Search & Filter Data Bulanan (Tanggal Pelatihan, Bidang Pelatihan, Provinsi, Jenis Kelamin) */}
            {(entries.length > 0 || hasMonthlyFilter) && (
              <div className="px-4 py-3 border-b border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/30 space-y-2.5">
                {monthlyFilterFields.length > 0 && (
                  <div className="flex flex-wrap items-end gap-2.5">
                    {monthlyFilterFields.map(({ key, field }) => {
                      const entryVals = entries.map(e => String(e.data_json?.[field.field_key] ?? '').trim()).filter(Boolean)
                      const optVals = parseOpsiField(field.opsi_pilihan)
                      const values = [...new Set([...optVals, ...entryVals])].sort((a, b) => a.localeCompare(b, 'id'))
                      return (
                        <label key={key} className="grid gap-1 text-[11px] text-gray-600 dark:text-gray-300 min-w-[140px]">
                          <span className="font-medium">{field.label}</span>
                          {key === 'tanggal' ? (
                            <input
                              type="date"
                              value={monthlyFilters[key] || ''}
                              onChange={e => setMonthlyFilters(prev => ({ ...prev, [key]: e.target.value }))}
                              className="form-input text-xs py-1"
                            />
                          ) : (
                            <select
                              value={monthlyFilters[key] || ''}
                              onChange={e => setMonthlyFilters(prev => ({ ...prev, [key]: e.target.value }))}
                              className="form-select text-xs py-1"
                            >
                              <option value="">Semua</option>
                              {values.map(v => <option key={v} value={v}>{v}</option>)}
                            </select>
                          )}
                        </label>
                      )
                    })}
                    {hasMonthlyFilter && (
                      <button
                        type="button"
                        onClick={() => setMonthlyFilters({})}
                        className="btn-secondary text-xs py-1 px-2.5"
                      >
                        <X size={12} /> Reset Filter
                      </button>
                    )}
                  </div>
                )}
                <div className="relative max-w-sm">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    placeholder={instructorRoster ? 'Cari nama, NIP, jabatan...' : 'Cari nama, NIK, pelatihan...'}
                    value={searchEntries}
                    onChange={e => setSearchEntries(e.target.value)}
                    className="form-input pl-8 text-xs py-1.5"
                  />
                </div>
              </div>
            )}

            {loading ? (
              <KkpLoading label="Memuat data bulanan…" />
            ) : filteredEntries.length === 0 ? (
              <div className="text-center py-14 text-gray-400 dark:text-gray-500">
                <FileSpreadsheet size={40} className="mx-auto mb-3 opacity-30" />
                <p className="text-sm font-medium text-gray-600 dark:text-gray-400">
                  Belum ada rincian data per-orang.
                </p>
                <p className="text-xs text-gray-400 mt-1">
                  {isAllUpt ? 'Pilih satu UPT untuk menambah/mengunggah data.' : 'Klik tombol "Tambah Baris" atau "Upload Excel" untuk melengkapi data.'}
                </p>
              </div>
            ) : (
              <>
                <div className="divide-y divide-gray-100 dark:divide-gray-800 overflow-x-auto">
                  {paginatedEntries.map((entry, idx) => {
                    const globalIdx = (currentPage - 1) * pageSize + idx + 1
                    return (
                      <div key={entry.id} className="flex items-center gap-3 px-4 py-3 hover:bg-gray-50 dark:hover:bg-gray-800/40 transition-colors">
                        <span className="text-xs text-gray-400 w-9 flex-shrink-0 tabular-nums text-right">{globalIdx}.</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-gray-900 dark:text-gray-100 truncate">
                            {entry.nama || entry.data_json?.nama || `Baris #${globalIdx}`}{entry.terlambat ? <> {<span title="Disimpan setelah deadline" className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">Terlambat</span>}</> : null}
                          </p>
                          <div className="flex items-center gap-3 text-xs text-gray-500 dark:text-gray-400 mt-0.5 flex-wrap">
                            {entry.status && (pengajuanEntri(entry.id) ? (
                              <Badge variant={pengajuanEntri(entry.id) === 'hapus' ? 'danger' : 'warning'}>{pengajuanEntri(entry.id) === 'hapus' ? 'Pengajuan Hapus' : 'Pengajuan Edit'}</Badge>
                            ) : (
                              <Badge variant={entry.status === 'disetujui' ? 'success' : entry.status === 'ditolak' ? 'danger' : 'warning'}>
                                {entry.status === 'disetujui' ? 'Disetujui' : entry.status === 'ditolak' ? 'Ditolak' : 'Menunggu Persetujuan'}
                              </Badge>
                            ))}
                            {entry.status === 'ditolak' && entry.catatan_admin && (
                              <span className="text-rose-600 dark:text-rose-400">Catatan: {entry.catatan_admin}</span>
                            )}
                            {isAllUpt && <span className="badge-blue text-[10px]">{uptLabelOf(entry.upt_key)}</span>}
                            {(entry.data_json?.nip || entry.nik) && <span>{instructorRoster ? 'NIP' : 'NIK'}: <span className="font-mono">{entry.data_json?.nip || entry.nik}</span></span>}
                            {instructorRoster && <span className={entry.data_json?.status_balai === 'Keluar' ? 'text-rose-600 dark:text-rose-400 font-medium' : 'text-emerald-700 dark:text-emerald-400'}>{entry.data_json?.status_balai || 'Aktif'}</span>}
                            {entry.data_json?.jenis_kelamin && <span>JK: {entry.data_json.jenis_kelamin}</span>}
                            {entry.data_json?.nama_pelatihan && <span className="text-blue-600 dark:text-blue-400 font-medium truncate">Pelatihan: {entry.data_json.nama_pelatihan}</span>}
                            {entry.data_json?.asal_instansi && <span>Instansi: {entry.data_json.asal_instansi}</span>}
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => setViewEntry(entry)}
                            className="p-1.5 rounded text-gray-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/30 transition-colors"
                            title="Lihat Rincian"
                          >
                            <Eye size={15} />
                          </button>
                          {!isAllUpt && (
                            <button
                              onClick={() => mintaEditEntry(entry)}
                              className="p-1.5 rounded text-gray-400 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/30 transition-colors"
                              title={!isAdmin && entry.status === 'disetujui' ? (pengajuanEntri(entry.id) ? 'Pengajuan masih menunggu Admin' : 'Ajukan edit ke Admin') : 'Edit Baris'}
                            >
                              <Edit size={15} />
                            </button>
                          )}
                          <button
                            onClick={() => deleteEntry(entry.id)}
                            className="p-1.5 rounded text-gray-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors"
                            title={entry.status === 'disetujui' ? 'Sudah disetujui — ajukan hapus ke Admin' : 'Hapus Baris'}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>

                {/* Controls Paginasi */}
                {totalEntryCount > 0 && (
                  <div className="flex items-center justify-between px-4 py-3 border-t border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/30 text-xs text-gray-500 dark:text-gray-400 flex-wrap gap-3">
                    <div className="flex items-center gap-2">
                      <span>Tampilkan</span>
                      <select
                        value={pageSize}
                        onChange={e => {
                          setPageSize(Number(e.target.value))
                          setCurrentPage(1)
                        }}
                        className="form-select text-xs py-1 px-2.5 w-auto"
                      >
                        <option value={25}>25 baris</option>
                        <option value={50}>50 baris</option>
                        <option value={100}>100 baris</option>
                        <option value={250}>250 baris</option>
                        <option value={500}>500 baris</option>
                      </select>
                      <span>dari <strong>{totalEntryCount.toLocaleString('id-ID')}</strong> total baris data</span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                        disabled={currentPage === 1}
                        className="px-3 py-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-40 transition-colors font-medium"
                      >
                        « Prev
                      </button>
                      <span className="px-2 font-semibold text-gray-700 dark:text-gray-300">
                        Halaman {currentPage} dari {totalPages}
                      </span>
                      <button
                        onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                        disabled={currentPage >= totalPages}
                        className="px-3 py-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-40 transition-colors font-medium"
                      >
                        Next »
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
          )
        ) : activeLevel === 'minggu' ? (
          /* ======================================================== */
          /* ===== LEVEL MINGGU — FORM INPUT MINGGUAN ================ */
          /* ======================================================== */
          <div className="card p-6 shadow-sm border border-gray-100 dark:border-gray-800">
            <div className="flex items-center justify-between mb-6 flex-wrap gap-2 border-b border-gray-100 dark:border-gray-800 pb-4">
              <div>
                <h3 className="font-semibold text-lg text-gray-900 dark:text-white flex items-center gap-2">
                  <span>{jenisData.judul}</span>
                  <span className="badge-neutral text-xs">Form Mingguan</span>
                  {lateRekap && <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">Terlambat</span>}
                  {currentUptLabel && <span className="badge-blue text-xs">{currentUptLabel}</span>}
                </h3>
                <p className="text-sm text-gray-500 dark:text-gray-400">{formatPeriodLabel(activePeriod)}</p>
              </div>
            </div>

            {loading ? (
              <KkpLoading label="Memuat data mingguan…" />
            ) : isAllUpt ? (
              <div className="text-center py-14 text-gray-400 dark:text-gray-500">
                <Building2 size={32} className="mx-auto mb-3 opacity-30" />
                <p className="text-sm font-medium text-gray-600 dark:text-gray-400">Pilih satu UPT untuk mengisi atau melihat data mingguan.</p>
                <p className="text-xs text-gray-400 mt-1">"Semua UPT" di sini cuma untuk mengosongkan data minggu ini sekaligus lewat tombol di atas.</p>
              </div>
            ) : fieldDefs.length === 0 ? (
              <p className="text-gray-400 text-sm text-center py-8">Belum ada kolom konfigurasi untuk jenis data mingguan ini.</p>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {existingBaris.length} {multiBaris ? sebutanBaris : 'baris'} tersimpan pada {formatPeriodLabel(activePeriod)}
                  </p>
                </div>
                {target && (
                  <form onSubmit={simpanTarget} className="flex items-end gap-3 flex-wrap rounded-xl border border-blue-100 bg-blue-50/60 dark:border-blue-900/50 dark:bg-blue-950/20 px-4 py-3">
                    <div>
                      <label className="form-label" htmlFor="target-peserta">Target peserta (orang)</label>
                      <input
                        id="target-peserta"
                        className="form-input w-44 tabular-nums"
                        inputMode="numeric"
                        placeholder={target.lalu ? formatAngka(target.lalu.nilai) : 'mis. 5.000'}
                        value={targetTeks}
                        onChange={e => setTargetTeks(formatKetikan(e.target.value))}
                      />
                    </div>
                    <button type="submit" disabled={menyimpanTarget} className="btn-secondary text-xs mb-0.5">
                      {menyimpanTarget ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} Simpan target
                    </button>
                    <p className="text-xs text-gray-500 dark:text-gray-400 flex-1 min-w-[220px] mb-1">
                      {target.ini !== null
                        ? `Target minggu ini: ${formatAngka(target.ini)} orang.`
                        : target.lalu
                          ? `Belum diisi minggu ini, jadi dipakai target ${formatAngka(target.lalu.nilai)} orang dari ${formatPeriodLabel(target.lalu.period)}. Isi hanya bila targetnya berubah.`
                          : 'Belum ada target. Cukup diisi sekali; minggu berikutnya memakai target ini sampai diubah.'}
                    </p>
                  </form>
                )}
                {butuhDaftarAdmin && (
                  <p className="text-xs rounded-lg bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-200 px-3 py-2">
                    Admin belum mengisi daftar KRO, RO, dan Komponen untuk balai ini. Hubungi Admin supaya daftarnya diisi; setelah itu
                    Anda cukup memilih dari daftar dan mengisi Sumber Dana, Pagu, dan Realisasi.
                  </p>
                )}

                {existingBaris.length === 0 && !(punyaKodeRO(fieldDefs) && struktur.length) ? (
                  isNihil ? (
                    <div className="text-center py-12 px-4 rounded-xl border border-sky-200 bg-sky-50/70 dark:border-sky-900/60 dark:bg-sky-950/30">
                      <div className="w-12 h-12 rounded-full bg-sky-100 dark:bg-sky-900/50 text-sky-600 dark:text-sky-400 flex items-center justify-center mx-auto mb-3">
                        <CheckCircle2 size={24} />
                      </div>
                      <h4 className="font-semibold text-gray-900 dark:text-white text-sm sm:text-base">
                        Laporan Nihil — Tidak Ada Kegiatan/Pelatihan
                      </h4>
                      <p className="text-xs text-gray-600 dark:text-gray-300 max-w-md mx-auto mt-1.5 leading-relaxed">
                        Satker Anda telah mengonfirmasi bahwa <strong>tidak ada pelatihan</strong> pada periode {formatPeriodLabel(activePeriod)}.
                        Di menu <strong>Monitoring Updating</strong>, status Satker Anda tetap tercatat <strong className="text-emerald-700 dark:text-emerald-400">Selesai (update)</strong> dan tidak mempengaruhi persentase capaian/rata-rata karena tidak ada data nol (0) yang dimasukkan.
                      </p>
                      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                        <button type="button" onClick={batalkanNihil} className="btn-secondary text-xs !text-rose-600 border-rose-200 hover:bg-rose-50">
                          <X size={14} /> Batalkan Status Nihil
                        </button>
                        <button type="button" onClick={openAddBaris} className="btn-primary text-xs">
                          <Plus size={14} /> Isi Data Pelatihan
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="text-center py-14 text-gray-400 dark:text-gray-500 border border-dashed border-gray-200 dark:border-gray-700 rounded-xl">
                      <FileSpreadsheet size={36} className="mx-auto mb-3 opacity-30" />
                      <p className="text-sm font-medium text-gray-600 dark:text-gray-400">
                        Belum ada data mingguan untuk periode ini.
                      </p>
                      <p className="text-xs text-gray-400 mt-1">
                        Klik tombol "{labelTambah}"{IMPOR_EXCEL_MINGGUAN.has(jenisData.key) ? ' atau "Upload Excel"' : ''} jika ada pelatihan, atau klik tombol <strong>"Tidak Ada Pelatihan (Nihil)"</strong> jika memang tidak ada kegiatan.
                      </p>
                      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                        <button type="button" onClick={openAddBaris} disabled={butuhDaftarAdmin} className="btn-primary text-xs">
                          <Plus size={14} /> {labelTambah}
                        </button>
                        {!isAllUpt && (
                          <button type="button" onClick={laporNihil} className="btn-secondary text-xs border-sky-300 text-sky-700 dark:border-sky-800 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/40">
                            <CheckCircle2 size={14} /> Tidak Ada Pelatihan (Nihil)
                          </button>
                        )}
                      </div>
                      {mingguLalu && (
                        <div className="mt-5 mx-auto max-w-md rounded-xl border border-blue-200 bg-blue-50 dark:border-blue-900/60 dark:bg-blue-950/30 px-4 py-3 text-left">
                          <p className="text-sm text-blue-900 dark:text-blue-200">
                            {formatPeriodLabel(mingguLalu.period)} sudah berisi {mingguLalu.jumlah} baris. Salin ke minggu ini, lalu cukup perbarui angka yang berubah (mis. realisasi).
                          </p>
                          <button type="button" onClick={() => salinMingguLalu()} disabled={menyalin} className="btn-primary text-xs mt-3">
                            {menyalin ? <Loader2 size={14} className="animate-spin" /> : <Copy size={14} />} Salin dari {formatPeriodLabel(mingguLalu.period)}
                          </button>
                        </div>
                      )}
                    </div>
                  )
                ) : punyaKodeRO(fieldDefs) ? (
                  // Data Anggaran: satu baris per RO (Pagu Total & Realisasi), klik untuk membuka rinciannya
                  <TabelRO
                    fields={fieldDefs}
                    items={existingBaris.map(b => ({ key: b.baris_ke, values: b.values, statusKode: b.status, status: statusBaris(b), aksi: aksiBaris(b) }))}
                    struktur={struktur}
                    onTambah={tambahDiRO}
                  />
                ) : (
                  <div className="overflow-x-auto border border-gray-200 dark:border-gray-700 rounded-xl">
                    <table className="text-xs border-collapse" style={{ minWidth: 'max-content', width: '100%' }}>
                      <thead>
                        <tr className="bg-gray-50 dark:bg-gray-800/60 text-gray-500 dark:text-gray-400 uppercase tracking-wide">
                          {multiBaris && <th className="text-center px-3 py-2.5 whitespace-nowrap font-semibold border-b border-gray-200 dark:border-gray-700">No</th>}
                          {[...fieldDefs, ...kolomHitungOf(jenisData.key)].map(f => (
                            <th key={f.field_key} className={`px-3 py-2.5 whitespace-nowrap font-semibold border-b border-gray-200 dark:border-gray-700 ${f.tipe === 'angka' ? 'text-right' : 'text-left'}`}>
                              {f.label}
                            </th>
                          ))}
                          <th className="text-left px-3 py-2.5 whitespace-nowrap font-semibold border-b border-gray-200 dark:border-gray-700">Status</th>
                          <th className="text-right px-3 py-2.5 whitespace-nowrap font-semibold border-b border-l border-gray-200 dark:border-gray-700">Aksi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                        {existingBaris.map((b, i) => {
                          return (
                            <tr key={b.baris_ke} className="hover:bg-gray-50/50 dark:hover:bg-gray-800/30">
                              {multiBaris && <td className="px-3 py-2 text-center tabular-nums text-gray-500 dark:text-gray-400">{i + 1}</td>}
                              {[...fieldDefs, ...kolomHitungOf(jenisData.key)].map(f => {
                                const val = denganHitung(jenisData.key, b.values)[f.field_key]
                                if (f.tipe === 'file') {
                                  return (
                                    <td key={f.field_key} className="px-3 py-2 whitespace-nowrap" style={{ maxWidth: 220 }}>
                                      <FileValueDisplay id={val} />
                                    </td>
                                  )
                                }
                                const isRupiah = isRupiahField(f)
                                const display = val !== undefined && val !== null && val !== ''
                                  ? (isRupiah ? `Rp ${Number(val).toLocaleString('id-ID')}` : f.tipe === 'angka' ? Number(val).toLocaleString('id-ID') : String(val))
                                  : null
                                return (
                                  <td
                                    key={f.field_key}
                                    className={`px-3 py-2 whitespace-nowrap ${f.tipe === 'angka' ? 'text-right tabular-nums text-gray-800 dark:text-gray-200' : 'text-left text-gray-700 dark:text-gray-300'}`}
                                    style={{ maxWidth: 220 }}
                                    title={display || ''}
                                  >
                                    {display ? <span className="block truncate">{display}</span> : <span className="text-gray-300 dark:text-gray-600">—</span>}
                                  </td>
                                )
                              })}
                              <td className="px-3 py-2 whitespace-nowrap">
                                {statusBaris(b)}
                              </td>
                              <td className="px-3 py-2 text-right whitespace-nowrap border-l border-gray-100 dark:border-gray-800">
                                {aksiBaris(b)}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                {multiBaris && existingBaris.length > 0 && (
                  <button type="button" onClick={openAddBaris} className="btn-secondary text-xs">
                    <Plus size={14} /> {jenisData.key === 'data_anggaran' ? 'Tambah KRO Baru' : `Tambah ${sebutanBaris} lain`}
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          /* ======================================================== */
          /* ===== LEVEL TRIWULAN & TAHUN — AUTO AGREGASI (SUM) ===== */
          /* ======================================================== */
          <div className="card p-6 shadow-sm border border-gray-100 dark:border-gray-800 space-y-6">
            <div className="flex items-center justify-between flex-wrap gap-2 border-b border-gray-100 dark:border-gray-800 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="p-1 rounded bg-blue-100 dark:bg-blue-900/50 text-blue-600 dark:text-blue-400">
                    <Calculator size={16} />
                  </span>
                  <h3 className="font-semibold text-lg text-gray-900 dark:text-white">
                    Auto-Agregasi {activeLevel === 'bulan' ? 'Bulanan' : activeLevel === 'triwulan' ? 'Triwulan' : 'Tahunan'}
                  </h3>
                </div>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  Otomatis direkap dari data mingguan <strong>{jenisData.judul}</strong> untuk {formatPeriodLabel(activePeriod)}, sesuai cara rekap tiap kolom (jumlah / nilai terakhir untuk angka kumulatif).
                </p>
              </div>
              <button
                onClick={() => exportAgregasiBreakdown({
                  jenisDataJudul: jenisData.judul,
                  periodLabel: formatPeriodLabel(activePeriod),
                  uptKey: currentUptKey,
                  fieldDefs,
                  totals: aggregatedData?.totals || {},
                  weekRows: aggregatedData?.weekRows || []
                })}
                className="btn-primary text-xs py-2 px-3"
                title="Download tabel rincian mingguan dan total akumulasi ke Excel"
              >
                <Download size={14} />
                Download Excel ({activeLevel === 'bulan' ? 'Bulanan' : activeLevel === 'triwulan' ? 'Triwulan' : 'Tahunan'})
              </button>
            </div>

            {loading ? (
              <KkpLoading label="Menghitung rekapitulasi…" />
            ) : (
              <>
                {/* Summary Cards */}
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-3">Total Akumulasi Periode</h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {fieldsAnggaran.filter(f => f.tipe === 'angka').map(field => {
                      const totalVal = aggregatedData?.totals?.[field.field_key] ?? 0
                      const isRupiah = isRupiahField(field)
                      return (
                        <div key={field.field_key} className="bg-gradient-to-br from-gray-50 to-white dark:from-gray-800 dark:to-gray-900 p-4 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm">
                          <p className="text-xs text-gray-500 dark:text-gray-400 font-medium truncate">{field.label}</p>
                          <p className="text-xl font-bold text-gray-900 dark:text-white mt-1">
                            {isRupiah
                              ? `Rp ${Number(totalVal).toLocaleString('id-ID')}`
                              : Number(totalVal).toLocaleString('id-ID')
                            }
                          </p>
                          <p className="text-[10px] text-gray-400 mt-0.5">{AGREGASI_SHORT[agregasiOf(field)]}</p>
                        </div>
                      )
                    })}
                  </div>
                </div>

                {/* Weekly breakdown table */}
                {aggregatedData?.weekRows && aggregatedData.weekRows.length > 0 && (
                  <div className="pt-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-3">
                      Rincian Sumber Data Mingguan ({aggregatedData.weekRows.filter(w => w.hasData).length} dari {aggregatedData.weekRows.length} minggu terisi)
                    </h4>
                    <div className="border border-gray-200 dark:border-gray-700 rounded-xl overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-gray-50 dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300">
                          <tr>
                            <th className="py-2.5 px-3 font-semibold">Periode Minggu</th>
                            {fieldsAnggaran.filter(f => f.tipe === 'angka').slice(0, 4).map(f => (
                              <th key={f.field_key} className="py-2.5 px-3 font-semibold text-right">{f.label}</th>
                            ))}
                            <th className="py-2.5 px-3 font-semibold text-center">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                          {aggregatedData.weekRows.map(w => (
                            <tr key={w.period.id} className="hover:bg-gray-50/50 dark:hover:bg-gray-800/30">
                              <td className="py-2.5 px-3 font-medium text-gray-900 dark:text-gray-100">{formatPeriodLabel(w.period)}</td>
                              {fieldsAnggaran.filter(f => f.tipe === 'angka').slice(0, 4).map(f => {
                                const val = w.values[f.field_key]
                                const isRupiah = isRupiahField(f)
                                return (
                                  <td key={f.field_key} className="py-2.5 px-3 text-right tabular-nums">
                                    {val !== undefined && val !== null
                                      ? (isRupiah ? `Rp ${Number(val).toLocaleString('id-ID')}` : Number(val).toLocaleString('id-ID'))
                                    : '-'
                                  }
                                  </td>
                                )
                              })}
                              <td className="py-2.5 px-3 text-center">
                                {w.hasData ? (
                                  <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 font-medium">
                                    <Check size={10} /> Terisi
                                  </span>
                                ) : (
                                  <span className="text-[11px] text-gray-400">Kosong</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )
      ) : (
        <div className="card p-8 text-center text-gray-400 dark:text-gray-500">
          <p>Tidak ada periode tersedia untuk level ini.</p>
        </div>
      )}
      </>
      )}

      {/* Tambah/Edit Baris Mingguan Modal */}
      {barisModal}
      <Modal open={kelolaStruktur} onClose={() => setKelolaStruktur(false)} title="Daftar KRO / RO / Komponen" maxWidth="max-w-4xl">
        {kelolaStruktur && <KelolaStrukturAnggaran onChanged={muatStruktur} />}
      </Modal>

      {/* Add/Edit Entry Modal */}
      <Modal
        open={addEntryModal}
        onClose={() => { setAddEntryModal(false); setEditEntry(null); setFormValues({}) }}
        title={editEntry ? 'Edit Baris Data' : 'Tambah Baris Rincian Data'}
        maxWidth="max-w-3xl"
      >
        <DynamicForm
          level="bulan"
          fields={fieldDefs}
          values={formValues}
          onChange={(key, val) => setFormValues(v => ({ ...v, [key]: val }))}
          disabled={false}
          onSubmit={(e) => { e.preventDefault(); saveEntry(formValues) }}
          loading={saving}
          jenisDataId={jenisData.id}
          uptKey={currentUptKey}
        />
      </Modal>

      {/* View Entry Modal */}
      <Modal
        open={!!viewEntry}
        onClose={() => setViewEntry(null)}
        title="Detail Rincian Data"
        maxWidth="max-w-2xl"
      >
        {viewEntry && (
          <div className="space-y-3 max-h-[70vh] overflow-y-auto pr-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {fieldsAnggaran.map(fd => {
                const isFull = fd.field_key === 'alamat' || fd.field_key.includes('link') || fd.field_key === 'nama_pelatihan'
                const val = viewEntry.data_json?.[fd.field_key] ?? '-'
                const tautan = tautanDariTeks(val)

                return (
                  <div key={fd.field_key} className={`p-2.5 rounded-lg bg-gray-50 dark:bg-gray-800/60 border border-gray-100 dark:border-gray-800 ${isFull ? 'sm:col-span-2' : ''}`}>
                    <p className="text-xs text-gray-400 font-medium">{fd.label}</p>
                    {tautan ? (
                      <a href={tautan.url} target="_blank" rel="noopener noreferrer" className="text-sm text-blue-600 hover:underline break-all">
                        {tautan.label || tautan.url}
                      </a>
                    ) : (
                      <p className="text-sm font-medium text-gray-800 dark:text-gray-200 break-words mt-0.5">
                        {val}
                      </p>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </Modal>

      {/* Upload Column Mapping Modal */}
      <Modal
        open={uploadModal}
        onClose={() => { if (!saving) { setUploadModal(false); setMappingData(null); setImportProgress(null) } }}
        title="Cocokkan Kolom & Validasi Excel"
        maxWidth="max-w-5xl"
      >
        {mappingData && (
          <ColumnMappingScreen
            excelHeaders={mappingData.headers}
            fieldDefs={fieldsAnggaran.filter(f => f.tipe !== 'file')}
            initialMapping={mappingData.initialMapping}
            rows={mappingData.rows}
            barisJudul={mappingData.barisJudul}
            jumlahBaris={mappingData.rows.length}
            onConfirm={handleImportConfirm}
            loading={saving}
            progress={importProgress}
            onCancel={() => { setUploadModal(false); setMappingData(null) }}
          />
        )}
      </Modal>
      <Modal open={!!importReport} onClose={closeImportReport} title="Hasil Impor Data Bulanan" maxWidth="max-w-3xl">
        {importReport && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {[
                ['Baris di file', importReport.total],
                ['Berhasil diproses', importReport.processed],
                ['Baris baru', importReport.baru],
                ['Diperbarui', importReport.diperbarui],
                ['Sudah sama', importReport.sama],
                ['Gagal dikirim', importReport.failedBatches.reduce((n, b) => n + b.rows.length, 0)],
              ].map(([label, value]) => (
                <div key={label} className="rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2">
                  <p className="text-xs text-gray-500 dark:text-gray-400">{label}</p>
                  <p className="text-lg font-semibold tabular-nums text-gray-900 dark:text-gray-100">{Number(value).toLocaleString('id-ID')}</p>
                </div>
              ))}
            </div>
            {importReport.menunggu && <p className="rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-800 dark:bg-blue-950/30 dark:text-blue-200">{importReport.menunggu}</p>}
            {importReport.dilewatiDisetujui > 0 && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-200">{importReport.dilewatiDisetujui.toLocaleString('id-ID')} baris yang sudah disetujui Admin tidak ditimpa.</p>}
            <div className="max-h-[42vh] space-y-2 overflow-y-auto">
              {importReport.duplicateGroups.length > 0 && (
                <section className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                  <h3 className="mb-1 font-semibold">NIK berulang — tetap diimpor</h3>
                  <ul className="list-disc space-y-1 pl-5">
                    {importReport.duplicateGroups.slice(0, 30).map((group, index) => <li key={index}>NIK {group.nik} · baris Excel {formatBarisExcel(group.rows)}</li>)}
                  </ul>
                  {importReport.duplicateGroups.length > 30 && <p className="mt-1">dan {importReport.duplicateGroups.length - 30} kelompok duplikat lainnya.</p>}
                </section>
              )}
              {importReport.numericNikRows?.length > 0 && (
                <section className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                  <strong>NIK terbaca sebagai angka.</strong> Periksa baris Excel {formatBarisExcel(importReport.numericNikRows)}. Excel dapat membulatkan digit NIK panjang atau menghilangkan nol di depan; format kolom NIK sebagai Teks sebelum mengimpor.
                </section>
              )}
              {importReport.emptyRows.length > 0 && (
                <section className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                  Baris kosong dilewati: {formatBarisExcel(importReport.emptyRows)}
                </section>
              )}
              {importReport.failedBatches.map((failure, index) => (
                <section key={index} className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200">
                  <strong>Baris Excel {formatBarisExcel(failure.rows)} gagal diproses:</strong> {failure.message}
                </section>
              ))}
              {importReport.extraKeys.length > 0 && <p className="text-xs text-gray-500">Kolom yang tidak dipetakan tetap disimpan sebagai data cadangan: {importReport.extraKeys.join(', ')}</p>}
              {!importReport.duplicateGroups.length && !importReport.emptyRows.length && !importReport.failedBatches.length && importReport.dilewatiDisetujui === 0 && <p className="text-sm text-emerald-700 dark:text-emerald-300">Semua baris berhasil diproses tanpa masalah yang terdeteksi.</p>}
            </div>
            <div className="flex justify-end border-t border-gray-100 pt-3 dark:border-gray-800">
              <button type="button" onClick={closeImportReport} className="btn-primary">Selesai</button>
            </div>
          </div>
        )}
      </Modal>
      <HapusMassalDialog
        open={!!clearDialog}
        onClose={() => setClearDialog(null)}
        onConfirm={confirmClear}
        isAdmin={isAdmin}
        count={clearDialog?.count || 0}
        title={clearDialog?.kind === 'entries' ? 'Hapus Semua Data Bulan Ini' : 'Kosongkan Data Minggu Ini'}
        details={[
          ['Jenis Data', jenisData.judul],
          ['UPT', currentUptLabel || currentUptKey],
          ['Periode', activePeriod ? formatPeriodLabel(activePeriod) : '-'],
        ]}
      />
    </div>
  )
}
