/**
 * views/PanduanPengguna.jsx
 * Panduan Pengguna di dalam aplikasi. Isinya dikirim server sesuai peran akun (be/src/modules/panduan/panduan.routes.ts): akun UPT
 * hanya menerima panduan UPT, akun Admin hanya panduan Admin.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { panduan } from '../lib/db'
import Markdown, { slug } from '../components/Markdown'
import PageHeader from '../components/PageHeader'
import { BookOpen, Search, Printer, RotateCcw, X } from 'lucide-react'
import KkpLoading from '../components/KkpLoading'

export default function PanduanPengguna() {
  return (
    <div className="space-y-6">
      <PageHeader title="Panduan Pengguna" description="Cara memakai aplikasi sesuai jenis akun Anda." />
      <IsiPanduan />
    </div>
  )
}

function IsiPanduan() {
  const [data, setData] = useState(null)
  const [galat, setGalat] = useState('')
  const [cari, setCari] = useState('')
  const [memuat, setMemuat] = useState(true)

  const muatPanduan = useCallback(async () => {
    setMemuat(true)
    setGalat('')
    try {
      const { data: d, error } = await panduan()
      if (error) throw error
      if (!d?.data?.isi) throw new Error('Isi panduan belum tersedia untuk akun ini.')
      setData(d.data)
    } catch (error) {
      setGalat(error?.message || 'Panduan gagal dimuat. Periksa koneksi lalu coba lagi.')
    } finally {
      setMemuat(false)
    }
  }, [])

  useEffect(() => { muatPanduan() }, [muatPanduan])

  const bagian = useMemo(() => {
    if (!data) return []
    return data.isi.split(/\n(?=## )/).slice(1).map(teks => {
      const judul = teks.split('\n')[0].replace(/^##\s+/, '').trim()
      return { judul, teks, id: slug(judul) }
    }).filter(b => b.judul)
  }, [data])
  const query = cari.trim().toLocaleLowerCase('id-ID')
  const bagianCocok = useMemo(() => !query ? bagian : bagian.filter(b => b.teks.toLocaleLowerCase('id-ID').includes(query)), [bagian, query])
  const daftarIsi = useMemo(() => bagianCocok.map(b => b.judul), [bagianCocok])

  // Pencarian: tampilkan hanya bagian (##) yang memuat kata yang dicari
  const isiTampil = useMemo(() => {
    if (!data) return ''
    const q = query
    if (!q) return data.isi
    return [data.isi.split('\n')[0], ...bagianCocok.map(b => b.teks)].join('\n\n')
  }, [data, bagianCocok, query])

  if (memuat) return <div className="card"><KkpLoading label="Memuat panduan" /></div>
  if (galat) return (
    <div className="card p-6 text-center">
      <p className="text-sm text-rose-600 dark:text-rose-400">{galat}</p>
      <button type="button" onClick={muatPanduan} className="btn-secondary text-sm mt-4"><RotateCcw size={15} /> Coba lagi</button>
    </div>
  )

  return (
    <div className="grid gap-6 lg:grid-cols-[240px_1fr] animate-fade-in">
      <aside className="lg:sticky lg:top-20 self-start space-y-3 print:hidden">
        <div className="card p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 flex items-center gap-2">
            <BookOpen size={14} /> Panduan {data.peran === 'admin' ? 'Admin' : 'UPT/Balai'}
          </p>
          <div className="relative mt-3">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
            <input className="form-input pl-8 pr-8 text-xs w-full" placeholder="Cari di panduan…" value={cari} onChange={e => setCari(e.target.value)} />
            {!!cari && <button type="button" onClick={() => setCari('')} aria-label="Hapus pencarian" className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700"><X size={14} /></button>}
          </div>
          {cari && <p className="mt-2 text-[11px] text-gray-500">{bagianCocok.length} bagian cocok</p>}
          {daftarIsi.length > 0 && (
            <nav aria-label="Daftar isi panduan" className="mt-3 space-y-0.5 max-h-[60vh] overflow-y-auto">
              {bagianCocok.map(({ judul: t, id }) => (
                <a key={id} href={`#${id}`} onClick={e => { e.preventDefault(); document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}
                  className="block rounded px-2 py-1 text-xs text-gray-600 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-300 dark:hover:bg-gray-800">
                  {t}
                </a>
              ))}
            </nav>
          )}
          <button type="button" onClick={() => window.print()} className="btn-secondary text-xs w-full mt-3"><Printer size={13} /> Cetak / Simpan PDF</button>
        </div>
      </aside>
      <article className="card p-6 md:p-8 max-w-4xl">
        {cari && bagianCocok.length === 0 && <p className="text-sm text-gray-500 mb-4">Tidak ada bagian panduan yang memuat “{cari}”. Coba kata lain atau hapus pencarian.</p>}
        <Markdown source={isiTampil} />
      </article>
    </div>
  )
}
