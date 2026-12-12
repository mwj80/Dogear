"use client";

export function RemoveKidForm({
  childId,
  displayName,
  linked = false,
  action
}: {
  childId: string;
  displayName: string;
  linked?: boolean;
  action: (formData: FormData) => void | Promise<void>;
}) {
  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    // P409: a linked teen is unlinked, not deleted: the teen keeps their account, books and reading progress.
    const ok = window.confirm(
      linked
        ? `Unlink ${displayName} from your family? They keep their own account, books and reading progress. Their rewards from your family are removed, and they can no longer use your family's balance. Your balance and history stay.`
        : `Remove ${displayName}? This deletes their reading progress and rewards. Ledger history stays.`
    );
    if (!ok) e.preventDefault();
  }

  return (
    <form action={action} style={{ marginTop: "2rem", paddingTop: "1rem", borderTop: "1px dashed var(--line)" }} onSubmit={onSubmit}>
      <input type="hidden" name="child_id" value={childId} />
      <button
        type="submit"
        className="btn secondary"
        style={{ fontSize: "0.85rem", minHeight: "44px", opacity: 0.85 }}
      >
        {linked ? "Unlink teen" : "Remove kid"}
      </button>
    </form>
  );
}
