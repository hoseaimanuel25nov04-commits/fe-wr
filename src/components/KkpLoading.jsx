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
          className="h-full w-full rounded-full object-contain animate-spin"
        />
      </span>
      {label && <span className="text-sm font-medium text-gray-500 dark:text-gray-400">{label}</span>}
    </div>
  )
}
