/**
 * views/DashboardHome.jsx
 * Dashboard utama: ringkasan dari data mingguan & bulanan sesuai ketersediaan.
 * Isi kartu/grafik diatur Admin (Kelola Dashboard).
 * Tiap kartu grafik punya tombol untuk beralih tampilan grafik batang / tabel angka (state lokal, tidak disimpan).
 * Grafik per UPT/Balai (Peserta Dilatih, Pagu vs Realisasi) awalnya tampil sebagai tabel; grafik total sebagai grafik.
 * Di bawah kelompok kartu "Realisasi Anggaran" ada grafik garis perkembangan realisasi per minggu (satu garis per
 * kartu di kelompok itu: RM, PNBP/BLU, SBSN, Total) dari minggu pertama tahun berjalan sampai minggu terpilih.
 * Akun UPT hanya melihat data UPT-nya sendiri; Admin melihat semua UPT.
 */
import { useState, useEffect, useMemo } from 'react'
import { db, getFeatures } from '../lib/db'
import { useAuth } from '../AuthContext'
import StatCard from '../components/StatCard'
import KkpLoading from '../components/KkpLoading'
import { formatPeriodLabel, sortPeriods, pickCurrentPeriod, namaBulan } from '../lib/periods'
import { ICONS, DEFAULT_WIDGETS, FIELD_PELATIHAN, groupWidgets } from '../lib/dashboardWidgets'
import { buatPetaPeran, peranKolom } from '../lib/peranRekap'
import { agregasiOf, isLastMode } from '../lib/agregasi'
import { buatSaringan } from '../lib/saringBaris'
import {
  BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, Cell, LabelList,
} from 'recharts'
import {
  BarChart3, ChevronLeft, ChevronRight, Hourglass, Table2, Info, ClipboardList, Filter, Building2, Layers
} from 'lucide-react'
import PageHeader from '../components/PageHeader'

const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0)
const formatRp = n => `Rp ${num(n).toLocaleString('id-ID')}`
const COMPACT = new Intl.NumberFormat('id-ID', { notation: 'compact', maximumFractionDigits: 1 })
const BULAN_PENDEK = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des']
const compactNumber = (satuan, v) => (satuan === 'rupiah' ? 'Rp ' : '') + COMPACT.format(num(v))
const samaTeks = (a, b) =>
  String(a ?? '').trim().toLowerCase().replace(/\s+/g, ' ') ===
  String(b ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

const MONTHLY_FIELD_ALIAS = {
  bidang_usaha: ['bidang_usaha', 'bidang_pelatihan'],
  program_prioritas: ['program_prioritas', 'jenis_pelatihan_dukungan_program_terobosan'],
}

export default function DashboardHome() {
  const { isAdmin, uptKey, uptLabel, profile } = useAuth()

  // Data mingguan, bulanan & filter parameter (Tahun, Bulan, Satker, Minggu, Sumber Data)
  const [weeks, setWeeks] = useState([])
  const [months, setMonths] = useState([])
  const [periodId, setPeriodId] = useState('all')
  const [tahun, setTahun] = useState(null)
  const [bulan, setBulan] = useState('all')
  const [selectedUpt, setSelectedUpt] = useState(isAdmin ? 'all' : (uptKey || 'all'))
  const [sumberData, setSumberData] = useState('auto') // 'auto' | 'minggu' | 'bulan'
  const [uptList, setUptList] = useState([])
  const [jenisData, setJenisData] = useState([])
  const [rekap, setRekap] = useState([])
  const [monthlyEntries, setMonthlyEntries] = useState([])
  const [targetRows, setTargetRows] = useState([])
  const [widgets, setWidgets] = useState(DEFAULT_WIDGETS)
  const [fieldDefs, setFieldDefs] = useState([])
  const [loadingRekap, setLoadingRekap] = useState(true)
  const [chartView, setChartView] = useState({}) // widget.id -> 'grafik' | 'tabel'

  useEffect(() => {
    loadMeta()
  }, [])

  useEffect(() => {
    if (tahun && (weeks.length || months.length)) loadRekap(tahun)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tahun, weeks.length, months.length])

  async function loadMeta() {
    const feat = await getFeatures()
    if (feat.dashboard) {
      const { data: w } = await db.from('dashboard_widgets').select('*').order('urutan')
      if (w && w.length) setWidgets(w)
    }
    const [{ data: p }, { data: upts }, { data: jds }, { data: fdefs }] = await Promise.all([
      db.from('periods').select('*').in('level', ['minggu', 'bulan']),
      db.from('upt_list').select('*').eq('aktif', true).order('label'),
      db.from('jenis_data').select('*').eq('aktif', true).order('created_at'),
      db.from('field_definitions').select('*').in('level', ['minggu', 'bulan']),
    ])
    setFieldDefs(fdefs || [])
    const allPeriods = sortPeriods(p || [])
    const weekList = allPeriods.filter(x => x.level === 'minggu')
    const monthList = allPeriods.filter(x => x.level === 'bulan')
    setWeeks(weekList)
    setMonths(monthList)
    setUptList(upts || [])
    setJenisData(jds || [])

    const defWeek = pickCurrentPeriod(weekList)
    const defMonth = pickCurrentPeriod(monthList)
    const def = defWeek || defMonth
    if (def) {
      setTahun(Number(def.tahun))
      setBulan(Number(def.bulan) || 'all')
      setPeriodId(defWeek ? defWeek.id : 'all')
    } else {
      setLoadingRekap(false)
    }
  }

  async function loadRekap(thn) {
    if (!thn || (!weeks.length && !months.length)) return
    setLoadingRekap(true)
    const yearWeekIds = weeks.filter(w => Number(w.tahun) === Number(thn)).map(w => w.id)
    const yearMonthIds = months.filter(m => Number(m.tahun) === Number(thn)).map(m => m.id)
    const entryPeriodIds = [...new Set([...yearMonthIds, ...yearWeekIds])]

    const feat = await getFeatures()
    const queries = []

    if (yearWeekIds.length) {
      let qRekap = db
        .from('rekap_nilai')
        .select('period_id, jenis_data_id, upt_key, baris_ke, field_key, value, value_text' + (feat.terlambat ? ', terlambat' : ''))
        .in('period_id', yearWeekIds)
      if (feat.persetujuanBaris) qRekap = qRekap.eq('status', 'disetujui')
      queries.push(
        qRekap,
        db.from('target_mingguan').select('jenis_data_id, upt_key, period_id, target').in('period_id', yearWeekIds),
      )
    } else {
      queries.push(Promise.resolve({ data: [] }), Promise.resolve({ data: [] }))
    }

    if (entryPeriodIds.length) {
      let qEnt = db
        .from('data_entries')
        .select('id, period_id, jenis_data_id, upt_key, nama, data_json, status')
        .in('period_id', entryPeriodIds)
      if (feat.persetujuanBaris) qEnt = qEnt.eq('status', 'disetujui')
      queries.push(qEnt)
    } else {
      queries.push(Promise.resolve({ data: [] }))
    }

    const [{ data: rekapData }, { data: tgtData }, { data: entData }] = await Promise.all(queries)
    setRekap(rekapData || [])
    setTargetRows(tgtData || [])
    setMonthlyEntries(entData || [])
    setLoadingRekap(false)
  }

  // Filter tahun & bulan
  const years = useMemo(() => {
    const set = new Set([...weeks, ...months].map(p => Number(p.tahun)).filter(Boolean))
    return [...set].sort((a, b) => a - b)
  }, [weeks, months])

  const weeksThisYear = useMemo(() => weeks.filter(w => Number(w.tahun) === Number(tahun)), [weeks, tahun])
  const monthsThisYear = useMemo(() => months.filter(m => Number(m.tahun) === Number(tahun)), [months, tahun])

  const weeksFiltered = useMemo(() => {
    if (bulan === 'all') return weeksThisYear
    return weeksThisYear.filter(w => Number(w.bulan) === Number(bulan))
  }, [weeksThisYear, bulan])

  const activeWeek = useMemo(() => (periodId && periodId !== 'all' ? weeks.find(w => w.id === periodId) : null), [weeks, periodId])

  const activeWeekIds = useMemo(() => {
    if (activeWeek) return [activeWeek.id]
    return weeksFiltered.map(w => w.id)
  }, [activeWeek, weeksFiltered])
  const activeWeekIdSet = useMemo(() => new Set(activeWeekIds), [activeWeekIds])

  const activeMonths = useMemo(() => {
    if (activeWeek) {
      return monthsThisYear.filter(m => Number(m.bulan) === Number(activeWeek.bulan))
    }
    if (bulan !== 'all') {
      return monthsThisYear.filter(m => Number(m.bulan) === Number(bulan))
    }
    return monthsThisYear
  }, [activeWeek, monthsThisYear, bulan])

  const activeMonthIds = useMemo(() => activeMonths.map(m => m.id), [activeMonths])
  const activeMonthIdSet = useMemo(() => new Set(activeMonthIds), [activeMonthIds])

  const labelPeriode = useMemo(() => {
    if (activeWeek) return formatPeriodLabel(activeWeek)
    if (bulan !== 'all') return `${namaBulan(bulan)} ${tahun}`
    return `Tahun ${tahun || ''}`
  }, [activeWeek, bulan, tahun])

  // UPT yang tampil: Admin = semua UPT atau yang dipilih; akun UPT = hanya UPT miliknya
  const scopeUpts = useMemo(() => {
    if (!isAdmin) return uptList.filter(u => u.key === uptKey)
    if (selectedUpt && selectedUpt !== 'all') return uptList.filter(u => u.key === selectedUpt)
    return uptList
  }, [isAdmin, uptList, uptKey, selectedUpt])
  const scopeKeys = useMemo(() => new Set(scopeUpts.map(u => u.key)), [scopeUpts])

  const selectedUptLabel = useMemo(() => {
    if (!isAdmin) return uptLabel || 'Balai Saya'
    if (selectedUpt === 'all') return `Semua Satker (${uptList.length} Balai)`
    return uptList.find(u => u.key === selectedUpt)?.label || selectedUpt
  }, [isAdmin, selectedUpt, uptList, uptLabel])

  const pickYear = thn => {
    setTahun(thn)
    setBulan('all')
    setPeriodId('all')
  }

  const pickBulan = bln => {
    setBulan(bln)
    setPeriodId('all')
  }

  const currentWeekIdx = useMemo(() => {
    if (!activeWeek) return -1
    return weeksFiltered.findIndex(w => w.id === activeWeek.id)
  }, [activeWeek, weeksFiltered])

  const weekOrder = useMemo(() => Object.fromEntries(weeks.map((w, i) => [w.id, i])), [weeks])
  const monthOrder = useMemo(() => Object.fromEntries(months.map((m, i) => [m.id, i])), [months])

  const weekIdToBulan = useMemo(() => {
    const m = {}
    weeks.forEach(w => { m[w.id] = Number(w.bulan) })
    return m
  }, [weeks])

  const monthIdToBulan = useMemo(() => {
    const m = {}
    months.forEach(mo => { m[mo.id] = Number(mo.bulan) })
    return m
  }, [months])

  const maxWeekOrder = useMemo(() => {
    if (activeWeek) return weekOrder[activeWeek.id] ?? 999999
    if (weeksFiltered.length > 0) return Math.max(...weeksFiltered.map(w => weekOrder[w.id] ?? -1))
    return 999999
  }, [activeWeek, weeksFiltered, weekOrder])

  const maxMonthOrder = useMemo(() => {
    if (activeMonths.length > 0) return Math.max(...activeMonths.map(m => monthOrder[m.id] ?? -1))
    return 999999
  }, [activeMonths, monthOrder])

  // rowsAll: seluruh isian mingguan sampai titik akhir periode yang dipilih (untuk nilai kumulatif pagu & realisasi)
  const rowsAll = useMemo(() => {
    return rekap.filter(r => scopeKeys.has(r.upt_key) && (weekOrder[r.period_id] ?? -1) <= maxWeekOrder)
  }, [rekap, scopeKeys, weekOrder, maxWeekOrder])

  // rows: hanya isian mingguan yang masuk periode filter aktif
  const rows = useMemo(() => {
    return rowsAll.filter(r => activeWeekIdSet.has(r.period_id))
  }, [rowsAll, activeWeekIdSet])

  // Data bulanan (data_entries) dalam cakupan UPT & periode
  const monthlyEntriesAll = useMemo(() => {
    return monthlyEntries.filter(e => {
      if (!scopeKeys.has(e.upt_key)) return false
      if (monthOrder[e.period_id] !== undefined) return monthOrder[e.period_id] <= maxMonthOrder
      if (weekOrder[e.period_id] !== undefined) return weekOrder[e.period_id] <= maxWeekOrder
      return false
    })
  }, [monthlyEntries, scopeKeys, monthOrder, maxMonthOrder, weekOrder, maxWeekOrder])

  const monthlyEntriesActive = useMemo(() => {
    return monthlyEntriesAll.filter(e => activeMonthIdSet.has(e.period_id) || activeWeekIdSet.has(e.period_id))
  }, [monthlyEntriesAll, activeMonthIdSet, activeWeekIdSet])

  const jdByKey = useMemo(() => {
    const m = {}
    jenisData.forEach(j => { m[j.key] = j })
    return m
  }, [jenisData])

  const jdById = useMemo(() => {
    const m = {}
    jenisData.forEach(j => { m[j.id] = j })
    return m
  }, [jenisData])

  const jdIdByKey = useMemo(() => {
    const m = {}
    jenisData.forEach(j => { m[j.key] = j.id })
    return m
  }, [jenisData])

  // Pasangan mingguan <-> bulanan (mis. masyarakat <-> data_masyarakat, aparatur <-> data_aparatur)
  const monthlyPartnerByWeeklyId = useMemo(() => {
    const m = {}
    jenisData.forEach(j => {
      if (j.level_utama === 'bulan' && j.pasangan_mingguan_id) m[j.pasangan_mingguan_id] = j
    })
    return m
  }, [jenisData])

  const modeOf = (jdId, field) => agregasiOf(fieldDefs.find(f => f.jenis_data_id === jdId && f.field_key === field) || { field_key: field })
  const cumulative = (jdId, field) => isLastMode(modeOf(jdId, field))
  const cocok = useMemo(() => buatSaringan(rowsAll), [rowsAll])
  const petaPeran = useMemo(() => buatPetaPeran(fieldDefs), [fieldDefs])

  const kolomJudul = useMemo(() => {
    const m = {}
    fieldDefs.forEach(f => { if (peranKolom(petaPeran, f.jenis_data_id, f.field_key) === 'judul') m[f.jenis_data_id] ??= f.field_key })
    return m
  }, [fieldDefs, petaPeran])

  const kolomOf = (jdId, field) => (field === FIELD_PELATIHAN ? kolomJudul[jdId] : field)
  const matching = (jdId, field, uptFilter, list, where) => {
    const fk = kolomOf(jdId, field)
    return list.filter(r => r.jenis_data_id === jdId && r.field_key === fk && (!uptFilter || r.upt_key === uptFilter) && cocok(r, where))
  }
  // Pada tampilan satu minggu saja, gunakan isian minggu sebelumnya untuk UPT/field yang kosong.
  // Ini hanya fallback visual dashboard; rentang/multi-minggu dan penyimpanan data tidak disentuh.
  const matchingWeeklyForDashboard = (jdId, field, uptFilter, list, where) => {
    const source = list || (cumulative(jdId, field) ? rowsAll : rows)
    const current = matching(jdId, field, uptFilter, source, where)
    if (current.length || !activeWeek || (list && list !== rows)) return current

    const previous = matching(
      jdId,
      field,
      uptFilter,
      rowsAll.filter(r => (weekOrder[r.period_id] ?? -1) < (weekOrder[activeWeek.id] ?? -1)),
      where,
    )
    if (!previous.length) return current
    const lastOrder = Math.max(...previous.map(r => weekOrder[r.period_id] ?? -1))
    return previous.filter(r => (weekOrder[r.period_id] ?? -1) === lastOrder)
  }
  const terisi = r => String(r.value_text ?? r.value ?? '').trim() !== ''

  const matchWhereEntry = (entry, where) => {
    if (!where) return true
    const data = entry.data_json || {}
    return Object.entries(where).every(([k, expected]) => {
      const candidates = MONTHLY_FIELD_ALIAS[k] || [k]
      const actual = candidates.map(c => data[c]).find(v => v !== undefined && v !== null && String(v).trim() !== '')
      return samaTeks(actual, expected)
    })
  }

  // Hitung nilai dari data_entries (bulanan) untuk jenis_data bulanan tertentu
  const sumMonthlyEntries = (monthlyJdId, field, list, where) => {
    if (!monthlyJdId) return 0
    const filtered = list.filter(e => {
      if (e.jenis_data_id !== monthlyJdId) return false
      if (monthlyJdId === jdIdByKey['data_instruktur_dan_widyaiswara']) {
        if (String(e.data_json?.status_balai || 'Aktif').toLowerCase() === 'keluar') return false
      }
      return matchWhereEntry(e, where)
    })
    if (!filtered.length) return 0

    if (field === FIELD_PELATIHAN) {
      const keys = new Set()
      filtered.forEach(e => {
        const judul = String(e.data_json?.nama_pelatihan || e.data_json?.judul_kegiatan || e.nama || '').trim().toLowerCase()
        if (!judul) return
        const tgl = String(e.data_json?.tanggal_pelatihan || '').trim()
        keys.add(`${e.upt_key}|${judul}|${tgl}`)
      })
      return keys.size
    }

    const fDef = fieldDefs.find(f => f.jenis_data_id === monthlyJdId && f.field_key === field)
    if (fDef?.tipe === 'angka') {
      if (isLastMode(agregasiOf(fDef))) {
        const perUpt = {}
        filtered.forEach(e => {
          const val = e.data_json?.[field]
          if (val === null || val === undefined || val === '') return
          const o = monthOrder[e.period_id] ?? weekOrder[e.period_id] ?? -1
          const cur = perUpt[e.upt_key]
          if (!cur || o > cur.o) perUpt[e.upt_key] = { o, v: num(val) }
          else if (o === cur.o) cur.v += num(val)
        })
        return Object.values(perUpt).reduce((a, x) => a + x.v, 0)
      }
      return filtered.reduce((acc, e) => acc + num(e.data_json?.[field]), 0)
    }

    // Data by-name (Data Masyarakat / Aparatur / Lulusan DUDIKA / Instruktur): setiap baris adalah 1 orang
    if (field === 'jumlah_peserta' || field === 'jumlah' || peranKolom(petaPeran, monthlyJdId, field) === 'peserta') {
      return filtered.reduce((acc, e) => {
        const explicit = e.data_json?.[field]
        if (explicit !== undefined && explicit !== null && explicit !== '' && Number.isFinite(Number(explicit))) {
          return acc + Number(explicit)
        }
        return acc + 1
      }, 0)
    }

    return filtered.reduce((acc, e) => acc + num(e.data_json?.[field]), 0)
  }

  // Hitung nilai dari data mingguan (rekap_nilai)
  const sumWeeklyRekap = (weeklyJdId, field, uptFilter, where, list) => {
    if (!weeklyJdId) return 0
    const isCum = cumulative(weeklyJdId, field)
    const dataList = list || (isCum ? rowsAll : rows)
    if (field === FIELD_PELATIHAN) return matchingWeeklyForDashboard(weeklyJdId, field, uptFilter, list || rows, where).filter(terisi).length
    if (!isCum) return matchingWeeklyForDashboard(weeklyJdId, field, uptFilter, dataList, where).reduce((a, r) => a + num(r.value), 0)
    const perUpt = {}
    matching(weeklyJdId, field, uptFilter, dataList, where).filter(r => r.value !== null && r.value !== undefined).forEach(r => {
      const o = weekOrder[r.period_id] ?? -1
      const cur = perUpt[r.upt_key]
      if (!cur || o > cur.o) perUpt[r.upt_key] = { o, v: num(r.value) }
      else if (o === cur.o) cur.v += num(r.value)
    })
    return Object.values(perUpt).reduce((a, x) => a + x.v, 0)
  }

  // Resolusi nilai item { jd, field, where } dengan dukungan data mingguan ATAU bulanan sesuai ketersediaan
  const resolveItemStats = (jdKey, field, uptFilter, where, explicitWeeklyList) => {
    if (explicitWeeklyList) {
      const wId = jdIdByKey[jdKey]
      const matched = matching(wId, field, uptFilter, explicitWeeklyList, where)
      return {
        value: sumWeeklyRekap(wId, field, uptFilter, where, explicitWeeklyList),
        upts: new Set(matched.map(r => r.upt_key)),
        usedWeekly: matched.length > 0,
        usedMonthly: false,
      }
    }

    const jd = jdByKey[jdKey]
    if (!jd) return { value: 0, upts: new Set(), usedWeekly: false, usedMonthly: false }

    const weeklyJd = jd.level_utama === 'bulan' ? (jdById[jd.pasangan_mingguan_id] || null) : jd
    const monthlyJd = jd.level_utama === 'bulan' ? jd : (monthlyPartnerByWeeklyId[jd.id] || null)
    const wId = weeklyJd?.id || null
    const mId = monthlyJd?.id || null

    if (sumberData === 'minggu') {
      const isCum = cumulative(wId, field)
      const list = isCum ? rowsAll : rows
      const matched = wId ? (isCum ? matching(wId, field, uptFilter, list, where) : matchingWeeklyForDashboard(wId, field, uptFilter, list, where)) : []
      return {
        value: sumWeeklyRekap(wId, field, uptFilter, where),
        upts: new Set(matched.map(r => r.upt_key)),
        usedWeekly: matched.length > 0,
        usedMonthly: false,
      }
    }

    if (sumberData === 'bulan') {
      const isCum = cumulative(mId, field)
      const entList = (isCum ? monthlyEntriesAll : monthlyEntriesActive).filter(e => !uptFilter || e.upt_key === uptFilter)
      const matchingEnt = entList.filter(e => e.jenis_data_id === mId && matchWhereEntry(e, where))
      return {
        value: sumMonthlyEntries(mId, field, entList, where),
        upts: new Set(matchingEnt.map(e => e.upt_key)),
        usedWeekly: false,
        usedMonthly: matchingEnt.length > 0,
      }
    }

    // Mode 'auto' (Sesuai Ketersediaan): per UPT & per bulan (tidak menggandakan jika keduanya terisi)
    const targetUpts = uptFilter ? [uptFilter] : scopeUpts.map(u => u.key)
    const isCumW = wId ? cumulative(wId, field) : false
    const isCumM = mId ? cumulative(mId, field) : false
    const preferMonthly = jd.level_utama === 'bulan'

    let totalValue = 0
    const usedUpts = new Set()
    let usedWeekly = false
    let usedMonthly = false

    for (const uKey of targetUpts) {
      if (isCumW || isCumM) {
        const wRowsUpt = wId ? rowsAll.filter(r => r.upt_key === uKey && r.jenis_data_id === wId) : []
        const mRowsUpt = mId ? monthlyEntriesAll.filter(e => e.upt_key === uKey && e.jenis_data_id === mId) : []
        const hasW = wRowsUpt.length > 0
        const hasM = mRowsUpt.length > 0
        if ((preferMonthly && hasM) || (!hasW && hasM)) {
          totalValue += sumMonthlyEntries(mId, field, mRowsUpt, where)
          if (mRowsUpt.some(e => matchWhereEntry(e, where))) usedUpts.add(uKey)
          usedMonthly = true
        } else if (hasW) {
          totalValue += sumWeeklyRekap(wId, field, uKey, where, rowsAll)
          if (matching(wId, field, uKey, rowsAll, where).length) usedUpts.add(uKey)
          usedWeekly = true
        }
        continue
      }

      if (activeWeek) {
        const wRowsUpt = wId ? rows.filter(r => r.upt_key === uKey && r.jenis_data_id === wId) : []
        const mRowsUpt = mId ? monthlyEntriesActive.filter(e => e.upt_key === uKey && e.jenis_data_id === mId) : []
        const hasW = wRowsUpt.length > 0 || (wId && matchingWeeklyForDashboard(wId, field, uKey, rows, where).length > 0)
        const hasM = mRowsUpt.length > 0
        if ((preferMonthly && hasM) || (!hasW && hasM)) {
          totalValue += sumMonthlyEntries(mId, field, mRowsUpt, where)
          if (mRowsUpt.some(e => matchWhereEntry(e, where))) usedUpts.add(uKey)
          usedMonthly = true
        } else if (hasW) {
          totalValue += sumWeeklyRekap(wId, field, uKey, where, rows)
          if (matchingWeeklyForDashboard(wId, field, uKey, rows, where).length) usedUpts.add(uKey)
          usedWeekly = true
        }
        continue
      }

      // Cakupan beberapa minggu / bulan (Semua Minggu): resolusi per bulan agar tidak dobel
      const bulanList = bulan !== 'all' ? [Number(bulan)] : [...new Set(activeMonths.map(m => Number(m.bulan)))].sort((a, b) => a - b)
      for (const b of bulanList) {
        const wRowsUptMonth = wId ? rows.filter(r => r.upt_key === uKey && r.jenis_data_id === wId && weekIdToBulan[r.period_id] === b) : []
        const mRowsUptMonth = mId ? monthlyEntriesActive.filter(e => e.upt_key === uKey && e.jenis_data_id === mId && (monthIdToBulan[e.period_id] ?? weekIdToBulan[e.period_id]) === b) : []
        const hasW = wRowsUptMonth.length > 0
        const hasM = mRowsUptMonth.length > 0
        if ((preferMonthly && hasM) || (!hasW && hasM)) {
          totalValue += sumMonthlyEntries(mId, field, mRowsUptMonth, where)
          if (mRowsUptMonth.some(e => matchWhereEntry(e, where))) usedUpts.add(uKey)
          usedMonthly = true
        } else if (hasW) {
          totalValue += sumWeeklyRekap(wId, field, uKey, where, wRowsUptMonth)
          if (matching(wId, field, uKey, wRowsUptMonth, where).length) usedUpts.add(uKey)
          usedWeekly = true
        }
      }
    }

    return { value: totalValue, upts: usedUpts, usedWeekly, usedMonthly }
  }

  const sum = (jdKey, field, uptFilter, where, list) => resolveItemStats(jdKey, field, uptFilter, where, list).value

  // Target peserta: tiap UPT memakai target minggu terakhir yang terisi (s.d. minggu terpilih), lalu dijumlah
  const targetOf = (jdKey, uptFilter) => {
    const perUpt = {}
    for (const r of targetRows) {
      if (r.jenis_data_id !== jdIdByKey[jdKey] || !scopeKeys.has(r.upt_key) || (uptFilter && r.upt_key !== uptFilter)) continue
      if (r.target === null || r.target === undefined || r.target === '') continue
      const o = weekOrder[r.period_id] ?? -1
      if (!perUpt[r.upt_key] || o > perUpt[r.upt_key].o) perUpt[r.upt_key] = { o, v: num(r.target) }
    }
    const nilai = Object.values(perUpt)
    return nilai.length ? nilai.reduce((a, x) => a + x.v, 0) : null
  }
  const catatanTarget = (c, satuan, nilai) => {
    if (!c.target) return null
    const t = targetOf(c.target)
    if (!t) return null
    const persen = (nilai / t) * 100
    return `Target ${fmt(satuan, t)} · ${persen.toLocaleString('id-ID', { maximumFractionDigits: 1 })}%`
  }

  const waitingNote = isAdmin ? 'Menunggu input UPT' : 'Menunggu input UPT Anda'
  const sumItems = (items = [], uptFilter, list) => items.reduce((a, it) => a + sum(it.jd, it.field, uptFilter, it.where, list), 0)
  const uptsOf = it => resolveItemStats(it.jd, it.field, null, it.where).upts
  const hasItems = (items = []) => items.some(it => uptsOf(it).size > 0)
  const fmt = (satuan, v) => (satuan === 'rupiah' ? formatRp(v) : num(v).toLocaleString('id-ID'))
  const groups = useMemo(() => groupWidgets(widgets), [widgets])
  const charts = groups.flatMap(g => g.widgets.filter(w => w.tipe === 'grafik'))

  const totalData = w => (w.konfigurasi?.series || []).map(sr => ({ name: sr.label, nilai: sumItems(sr.items), warna: sr.warna || '#1B5FA8' }))
  const chartData = w => scopeUpts.map(u => {
    const row = { name: u.label }
    ;(w.konfigurasi?.series || []).forEach(sr => { row[sr.label] = sumItems(sr.items, u.key) })
    return row
  })
  const noteFor = items => {
    const uptSet = new Set()
    let wFlag = false
    let mFlag = false
    for (const it of items || []) {
      const st = resolveItemStats(it.jd, it.field, null, it.where)
      st.upts.forEach(u => uptSet.add(u))
      if (st.usedWeekly) wFlag = true
      if (st.usedMonthly) mFlag = true
    }
    const srcTag = wFlag && mFlag ? ' · Mingguan & Bulanan' : mFlag ? ' · Data Bulanan' : ''
    return isAdmin
      ? `${uptSet.size} dari ${scopeUpts.length} UPT sudah input${srcTag}`
      : `Sudah diinput UPT Anda${srcTag}`
  }

  const activeSourceSummary = useMemo(() => {
    const hasW = rows.length > 0
    const hasM = monthlyEntriesActive.length > 0
    if (sumberData === 'minggu') return 'Sumber Data: Khusus Data Mingguan'
    if (sumberData === 'bulan') return 'Sumber Data: Khusus Data Bulanan'
    if (hasW && hasM) return 'Sumber Data: Mingguan & Bulanan (sesuai ketersediaan)'
    if (hasM) return 'Sumber Data: Data Bulanan (otomatis karena mingguan belum tersedia)'
    if (hasW) return 'Sumber Data: Data Mingguan'
    return 'Sumber Data: Otomatis (Mingguan / Bulanan)'
  }, [sumberData, rows.length, monthlyEntriesActive.length])

  const anyData = rowsAll.length > 0 || monthlyEntriesAll.length > 0

  // Minggu terpilih belum ada isian mingguan maupun bulanan: info minggu terakhir yang terisi
  const lastFilledWeek = useMemo(() => {
    if (rows.length || monthlyEntriesActive.length || !rowsAll.length || sumberData === 'bulan') return null
    const o = Math.max(...rowsAll.map(r => weekOrder[r.period_id] ?? -1))
    return weeks[o] || null
  }, [rows.length, monthlyEntriesActive.length, rowsAll, weekOrder, weeks, sumberData])

  // Grafik garis perkembangan realisasi: minggu 1 tahun berjalan s.d. minggu terpilih
  const realisasiGroup = useMemo(() => groups.find(g => /realisasi/i.test(g.nama) && g.widgets.some(w => w.tipe === 'kartu')), [groups])
  const realisasiLines = useMemo(() => (realisasiGroup?.widgets || []).filter(w => w.tipe === 'kartu'), [realisasiGroup])
  const trendData = useMemo(() => {
    if (!realisasiLines.length || sumberData === 'bulan') return []
    const maxOrder = activeWeek ? (weekOrder[activeWeek.id] ?? -1) : maxWeekOrder
    const targetWeeks = weeksThisYear.filter(w => (weekOrder[w.id] ?? -1) <= maxOrder)
    return targetWeeks.map(w => {
      const o = weekOrder[w.id]
      const upTo = rowsAll.filter(r => (weekOrder[r.period_id] ?? -1) <= o)
      const point = { name: `${BULAN_PENDEK[(w.bulan || 1) - 1]} M${w.minggu_ke ?? ''}`, label: formatPeriodLabel(w) }
      realisasiLines.forEach(k => { point[k.judul] = sumItems(k.konfigurasi?.items, undefined, upTo) })
      return point
    })
  }, [realisasiLines, activeWeek, maxWeekOrder, weeksThisYear, weekOrder, rowsAll, sumberData]) // eslint-disable-line react-hooks/exhaustive-deps

  const TREND_COLORS = ['#1B5FA8', '#0ea5e9', '#f59e0b', '#2F9E6E', '#7c3aed', '#e11d48']
  const lineColor = (k, i) => (k.konfigurasi?.sorot ? '#0B3A73' : TREND_COLORS[i % TREND_COLORS.length])
  const garisTrend = realisasiLines.filter(k => !k.konfigurasi?.sorot)
  const totalTrend = realisasiLines.find(k => k.konfigurasi?.sorot)

  return (
    <div className="space-y-6 animate-fade-in">
      <PageHeader
        title="Dashboard"
        description={`${profile?.nama_lengkap || 'Pengguna'} · ${new Date().toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}${isAdmin ? ' · Admin' : uptLabel ? ` · ${uptLabel}` : ''}`}
      />

      <a href="/monitoring-updating" className="flex min-h-14 items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700 transition-colors hover:border-emerald-300 hover:bg-emerald-50/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700">
        <span className="flex items-center gap-3"><ClipboardList size={19} className="text-emerald-700" /><span><strong className="block">Monitoring Updating</strong><span className="text-xs text-slate-500">Lihat progres pengisian laporan mingguan dan bulanan per Satker.</span></span></span>
        <span className="text-xs font-semibold text-emerald-800">Buka monitoring</span>
      </a>

      {/* Filter Bar Dashboard (Tahun, Bulan, Minggu, Satker, Sumber Data) */}
      <div className="card p-4 shadow-sm border border-gray-100 dark:border-gray-800 space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide">
            <Filter size={14} className="text-blue-500" />
            <span>Filter Dashboard: {labelPeriode} · {selectedUptLabel}</span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 dark:bg-blue-950/40 px-2.5 py-0.5 text-[11px] font-medium text-blue-700 dark:text-blue-300">
              <Layers size={12} /> {activeSourceSummary}
            </span>
            {activeWeek && (
              <span className="text-xs text-gray-500 dark:text-gray-400">
                {new Date(activeWeek.tanggal_mulai).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })}
                {' – '}
                {new Date(activeWeek.tanggal_selesai).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}
                {' · batas '}
                {new Date(activeWeek.deadline).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {/* Tahun */}
          <div>
            <label className="form-label text-xs">Tahun</label>
            <select
              className="form-select text-sm w-full font-medium"
              value={tahun ?? ''}
              onChange={e => pickYear(Number(e.target.value))}
              title="Tahun Anggaran"
            >
              {years.map(y => <option key={y} value={y}>{y}</option>)}
            </select>
          </div>

          {/* Bulan */}
          <div>
            <label className="form-label text-xs">Bulan</label>
            <select
              className="form-select text-sm w-full font-medium text-blue-600 dark:text-blue-400"
              value={bulan}
              onChange={e => pickBulan(e.target.value === 'all' ? 'all' : Number(e.target.value))}
              title="Filter Bulan"
            >
              <option value="all">Semua Bulan (Setahun Penuh)</option>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(m => (
                <option key={m} value={m}>{m}. {namaBulan(m)} {tahun}</option>
              ))}
            </select>
          </div>

          {/* Minggu Pelaporan */}
          <div>
            <label className="form-label text-xs">Minggu Pelaporan</label>
            <div className="flex items-center gap-1">
              <select
                className="form-select text-sm w-full"
                value={periodId}
                onChange={e => setPeriodId(e.target.value)}
                title="Pilih Minggu Pelaporan"
                disabled={sumberData === 'bulan'}
              >
                <option value="all">Semua Minggu ({weeksFiltered.length} Minggu)</option>
                {weeksFiltered.map(w => (
                  <option key={w.id} value={w.id}>{formatPeriodLabel(w)}</option>
                ))}
              </select>
              {activeWeek && sumberData !== 'bulan' && (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    className="btn-secondary text-xs p-2"
                    disabled={currentWeekIdx <= 0}
                    onClick={() => setPeriodId(weeksFiltered[currentWeekIdx - 1]?.id)}
                    title="Minggu sebelumnya"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    type="button"
                    className="btn-secondary text-xs p-2"
                    disabled={currentWeekIdx < 0 || currentWeekIdx >= weeksFiltered.length - 1}
                    onClick={() => setPeriodId(weeksFiltered[currentWeekIdx + 1]?.id)}
                    title="Minggu berikutnya"
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Satker / Balai */}
          <div>
            <label className="form-label text-xs">Satker / Balai</label>
            {isAdmin ? (
              <select
                className="form-select text-sm w-full font-medium"
                value={selectedUpt}
                onChange={e => setSelectedUpt(e.target.value)}
                title="Filter Balai/Satker"
              >
                <option value="all">Semua Satker ({uptList.length} Balai)</option>
                {uptList.map(u => (
                  <option key={u.key} value={u.key}>{u.label}</option>
                ))}
              </select>
            ) : (
              <div className="h-[38px] px-3 py-2 bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg text-sm font-semibold flex items-center gap-1.5 truncate">
                <Building2 size={14} className="text-blue-500 flex-shrink-0" />
                <span className="truncate">{uptList.find(u => u.key === uptKey)?.label || uptLabel || 'Balai Saya'}</span>
              </div>
            )}
          </div>

          {/* Sumber Data */}
          <div>
            <label className="form-label text-xs">Sumber Data</label>
            <select
              className="form-select text-sm w-full font-medium"
              value={sumberData}
              onChange={e => {
                const next = e.target.value
                setSumberData(next)
                if (next === 'bulan') setPeriodId('all')
              }}
              title="Pilih sumber data Dashboard"
            >
              <option value="auto">Otomatis (Sesuai Ketersediaan)</option>
              <option value="minggu">Data Mingguan</option>
              <option value="bulan">Data Bulanan</option>
            </select>
          </div>
        </div>
      </div>

      {loadingRekap ? (
        <div className="card">
          <KkpLoading className="py-16" label="Memuat data dashboard…" />
        </div>
      ) : (
        <>
          {lastFilledWeek && (
            <div className="flex items-start gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-800 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
              <Info size={16} className="mt-0.5 shrink-0" />
              <span>
                {labelPeriode} belum ada isian mingguan yang disetujui. Dashboard memakai nilai minggu terakhir yang tersedia,
                yaitu <strong>{formatPeriodLabel(lastFilledWeek)}</strong>, sebagai tampilan sementara. Data input tidak berubah.
              </span>
            </div>
          )}

          {/* Kartu & grafik — isi diatur Admin di menu Kelola Dashboard */}
          {groups.filter(g => g.widgets.some(w => w.tipe === 'kartu')).map(g => (
            <div key={g.nama}>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-600 dark:text-gray-400 mb-3">
                {g.nama}{g.widgets.some(w => w.gaya === 'berwarna') && ` — ${labelPeriode}`}
              </h3>
              <div className={`grid grid-cols-1 sm:grid-cols-2 gap-3 ${g.widgets.length >= 4 ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
                {g.widgets.filter(w => w.tipe === 'kartu').map(w => {
                  const c = w.konfigurasi || {}
                  const has = hasItems(c.items)
                  const value = sumItems(c.items)
                  if (w.gaya === 'putih') {
                    return (
                      <div key={w.id} className="card p-4">
                        <p className="text-xs text-gray-500">{w.judul}</p>
                        <p className={`text-2xl font-bold font-display tabular-nums ${c.sorot ? 'text-emerald-700 dark:text-emerald-300' : ''}`}>
                          {has ? fmt(w.satuan, value) : '–'}
                        </p>
                        <p className="text-[11px] text-gray-400 mt-0.5">
                          {has ? (c.pembanding?.length ? `${c.pembandingLabel || 'Pembanding'} ${fmt(w.satuan, sumItems(c.pembanding))}` : noteFor(c.items)) : waitingNote}
                        </p>
                      </div>
                    )
                  }
                  return (
                    <StatCard
                      key={w.id}
                      icon={ICONS[w.ikon] || BarChart3}
                      color={w.warna || 'bg-blue-600'}
                      label={w.judul}
                      value={has ? fmt(w.satuan, value) : '–'}
                      note={has ? (catatanTarget(c, w.satuan, value) || (c.pembanding?.length ? `${c.pembandingLabel || 'Pembanding'} ${fmt(w.satuan, sumItems(c.pembanding))}` : noteFor(c.items))) : (catatanTarget(c, w.satuan, 0) || waitingNote)}
                    />
                  )
                })}
              </div>
              {g === realisasiGroup && trendData.length > 0 && (
                <>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-600 dark:text-gray-400 mt-6 mb-3">Realisasi Anggaran per Minggu</h3>
                  <div className="card p-4">
                    <div style={{ height: 280 }}>
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={trendData} margin={{ top: 8, right: 16, bottom: 4, left: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E3E8EF" />
                          <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} minTickGap={8} />
                          <YAxis tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={v => compactNumber('rupiah', v)} axisLine={false} tickLine={false} width={84} />
                          <Tooltip content={({ active, payload }) => {
                            if (!active || !payload?.length) return null
                            const titik = payload[0].payload
                            return (
                              <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs shadow-md">
                                <p className="font-semibold text-gray-900 mb-1">{titik.label}</p>
                                {payload.map(p => (
                                  <p key={p.dataKey} className="flex justify-between gap-4" style={{ color: p.color }}>
                                    <span>{p.name}</span><span className="tabular-nums">{formatRp(p.value)}</span>
                                  </p>
                                ))}
                                {totalTrend && (
                                  <p className="flex justify-between gap-4 mt-1 pt-1 border-t border-gray-100 font-semibold text-gray-900">
                                    <span>{totalTrend.judul}</span><span className="tabular-nums">{formatRp(titik[totalTrend.judul])}</span>
                                  </p>
                                )}
                              </div>
                            )
                          }} />
                          <Legend wrapperStyle={{ fontSize: 12 }} itemSorter={null} />
                          {garisTrend.map((k, i) => (
                            <Line
                              key={k.id}
                              type="monotone"
                              dataKey={k.judul}
                              name={k.judul}
                              stroke={lineColor(k, i)}
                              strokeWidth={k.konfigurasi?.sorot ? 3 : 2}
                              dot={trendData.length <= 12 ? { r: 3 } : false}
                              activeDot={{ r: 5 }}
                            />
                          ))}
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                </>
              )}
            </div>
          ))}

          {/* Grafik */}
          {charts.length > 0 && (!anyData ? (
            <div className="card p-6 text-center text-sm text-gray-400">
              <Hourglass size={28} className="mx-auto mb-2 opacity-40" />
              {isAdmin
                ? 'Menunggu UPT memasukkan data mingguan atau bulanan. Grafik akan tampil otomatis setelah ada isian.'
                : 'Menunggu Anda memasukkan data mingguan atau bulanan di menu Input Data.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {charts.map(w => {
                const series = w.konfigurasi?.series || []
                const total = w.konfigurasi?.tampilan === 'total'
                const view = chartView[w.id] || (total ? 'grafik' : 'tabel')
                const data = total ? totalData(w) : chartData(w)
                const jumlahBatang = new Set(series.map((sr, i) => sr.tumpuk || `#${i}`)).size
                return (
                  <div key={w.id} className="card p-4">
                    <div className="flex items-center justify-between mb-3">
                      <h4 className="text-base font-semibold">{w.judul}{isAdmin && !total ? ' per UPT/Balai' : ''}</h4>
                      <div className="flex items-center rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden shrink-0">
                        <button
                          type="button"
                          className={`p-1.5 ${view === 'grafik' ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-gray-700'}`}
                          onClick={() => setChartView(v => ({ ...v, [w.id]: 'grafik' }))}
                          title="Tampilkan sebagai grafik"
                        >
                          <BarChart3 size={14} />
                        </button>
                        <button
                          type="button"
                          className={`p-1.5 ${view === 'tabel' ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-gray-700'}`}
                          onClick={() => setChartView(v => ({ ...v, [w.id]: 'tabel' }))}
                          title="Tampilkan sebagai tabel angka"
                        >
                          <Table2 size={14} />
                        </button>
                      </div>
                    </div>
                    {total && view === 'tabel' ? (
                      <table className="w-full text-sm">
                        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                          {data.map((row, i) => (
                            <tr key={i}>
                              <td className="py-2 px-2">{row.name}</td>
                              <td className="py-2 px-2 text-right tabular-nums">{fmt(w.satuan, row.nilai)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : total ? (
                      <div style={{ height: 260 }}>
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={data} margin={{ top: 20, right: 16, bottom: 4, left: 0 }}>
                            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E3E8EF" />
                            <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#334155' }} interval={0} axisLine={false} tickLine={false} />
                            <YAxis tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={v => compactNumber(w.satuan, v)} allowDecimals={w.satuan === 'rupiah'} axisLine={false} tickLine={false} width={48} />
                            <Tooltip formatter={v => [fmt(w.satuan, v), w.judul]} cursor={{ fill: 'rgba(15, 82, 166, 0.06)' }} />
                            <Bar dataKey="nilai" radius={[4, 4, 0, 0]} maxBarSize={56}>
                              {data.map((row, i) => <Cell key={i} fill={row.warna} />)}
                              <LabelList dataKey="nilai" position="top" formatter={v => fmt(w.satuan, v)} style={{ fontSize: 11, fill: '#334155' }} />
                            </Bar>
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    ) : view === 'tabel' ? (
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="text-left text-xs uppercase tracking-wide text-gray-500 border-b border-gray-200 dark:border-gray-700">
                              <th className="py-2 px-2">UPT/Balai</th>
                              {series.map((sr, i) => <th key={i} className="py-2 px-2 text-right">{sr.label}</th>)}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                            {data.map((row, i) => (
                              <tr key={i}>
                                <td className="py-2 px-2">{row.name}</td>
                                {series.map((sr, j) => <td key={j} className="py-2 px-2 text-right tabular-nums">{fmt(w.satuan, row[sr.label])}</td>)}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div style={{ height: Math.max(160, data.length * (14 + jumlahBatang * 12) + 70) }}>
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, bottom: 4, left: 4 }} barCategoryGap="22%">
                            <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#E3E8EF" />
                            <XAxis type="number" tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={v => compactNumber(w.satuan, v)} allowDecimals={w.satuan === 'rupiah'} axisLine={false} tickLine={false} />
                            <YAxis type="category" dataKey="name" width={132} tick={{ fontSize: 11, fill: '#334155' }} interval={0} axisLine={false} tickLine={false} />
                            <Tooltip formatter={v => fmt(w.satuan, v)} cursor={{ fill: 'rgba(15, 82, 166, 0.06)' }} />
                            <Legend wrapperStyle={{ fontSize: 12 }} itemSorter={null} />
                            {series.map((sr, i) => <Bar key={i} dataKey={sr.label} name={sr.label} fill={sr.warna || '#1B5FA8'} stackId={sr.tumpuk || undefined} radius={sr.tumpuk ? 0 : [0, 4, 4, 0]} maxBarSize={14} />)}
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
        </>
      )}
    </div>
  )
}
