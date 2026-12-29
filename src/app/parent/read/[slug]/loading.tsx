// P582: the parent reader keeps its own plain look while it loads, so the dashboard skeleton does not show on reader routes.
export default function Loading() {
  return (
    <main aria-busy="true">
      <p role="status" className="muted">Loading the book…</p>
    </main>
  );
}
