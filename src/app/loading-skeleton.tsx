/**
 * P359: the placeholder shown while a slow signed-in page loads (used by the loading.tsx files). Plain server markup, no
 * data and no script: grey bars in the page's card style, announced once to screen readers ("Loading…"), and the shimmer
 * stops for anyone who asked for reduced motion. Not used on the reader routes.
 */
export default function LoadingSkeleton({ label = "Loading…", cards = 2 }: { label?: string; cards?: number }) {
  const bar = (w: string, h = "0.9rem") => <div className="ll-skel-bar" style={{ width: w, height: h }} />;
  return (
    <main className="ll-skel" aria-busy="true">
      <style>{`
        .ll-skel { max-width: 960px; margin: 0 auto; padding: 1rem; }
        .ll-skel-bar { background: linear-gradient(90deg, #ebe5da 25%, #f6f2ea 50%, #ebe5da 75%); background-size: 200% 100%;
          border-radius: 6px; margin: 0.55rem 0; animation: ll-skel-shimmer 1.4s ease-in-out infinite; }
        @keyframes ll-skel-shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
        @media (prefers-reduced-motion: reduce) { .ll-skel-bar { animation: none; } }
        .ll-skel-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
      `}</style>
      <p role="status" className="ll-skel-sr">{label}</p>
      <div aria-hidden="true">
        {bar("45%", "1.6rem")}
        {Array.from({ length: cards }, (_, i) => (
          <div key={i} className="card">
            {bar("35%", "1.15rem")}
            {bar("90%")}
            {bar("75%")}
            {bar("60%")}
          </div>
        ))}
      </div>
    </main>
  );
}
