// P582: the reader keeps its own plain look while it loads, so Kid Home's skeleton does not show on reader routes.
export default function Loading() {
  return (
    <main aria-busy="true">
      <p role="status" className="muted">Loading your book…</p>
    </main>
  );
}
