export default function KkpLoading({ label = 'Memuat data…', className = '', size = 56 }) {
  return (
    <div className={`flex flex-col items-center justify-center gap-3 py-10 text-center ${className}`} role="status" aria-live="polite">
      <span
        className="inline-flex items-center justify-center rounded-full bg-white p-1.5 shadow-sm ring-1 ring-black/10"
        style={{ width: size + 12, height: size + 12 }}
      >
        <img
          src="/logo-kkp.jpg"
          alt="Logo Kementerian Kelautan dan Perikanan"
          className="h-full w-full rounded-full object-contain"
        />
      </span>
      {label && <span className="text-sm font-medium text-gray-500 dark:text-gray-400">
        {String(label).replace(/\.{3}|…$/, '')}
        <span className="inline-flex items-center gap-1 pl-1.5 align-middle" aria-hidden="true">
          {[0, 1, 2].map(i => <span key={i} className="h-1.5 w-1.5 rounded-full bg-sky-500 animate-pulse" style={{ animationDelay: `${i * 180}ms`, boxShadow: '0 0 7px rgba(14,165,233,.8)' }} />)}
        </span>
      </span>}
    </div>
  )
}
