export function VolcanoIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 64 64" fill="none" aria-hidden="true" focusable="false">
    <path d="M10 47 24 17Q27 11 30 17L39 34Q42 39 45 34L49 27Q52 22 55 27L60 47Z" stroke="currentColor" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}

export default function Brand({ large = false }: { large?: boolean }) {
  return <>
    <div className={large ? 'brand-mark brand-mark-large' : 'brand-mark'}><VolcanoIcon /></div>
    <div className="brand-copy">
      <strong className="brand-name">Кам<span className="brand-accent">ЧАТ</span>ка</strong>
      <span className="brand-tagline">корпоративный мессенджер компании Лотос Групп</span>
    </div>
  </>;
}
