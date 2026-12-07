import { avatarColor } from "@/lib/family-device";
import { AVATARS, avatarByKey } from "@/lib/avatars";

/** P141: a kid's picture: their chosen avatar, or their first initial on a coloured circle. */
export function Avatar({ id, name, avatar, size }: { id: string; name: string; avatar?: string | null; size: number }) {
  const a = avatarByKey(avatar);
  return (
    <span
      aria-hidden="true"
      data-avatar={a?.key ?? "initial"}
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        background: avatarColor(id),
        color: "#fff",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: size * (a ? 0.55 : 0.45),
        fontWeight: 700,
        lineHeight: 1
      }}
    >
      {a ? a.emoji : (name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}

/** P141: the grid of built-in avatars; each button saves that avatar. */
export function AvatarPicker({
  childId,
  current,
  action
}: {
  childId: string;
  current: string | null;
  action: (formData: FormData) => void | Promise<void>;
}) {
  return (
    <form action={action}>
      <input type="hidden" name="child_id" value={childId} />
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", margin: "0.5rem 0" }}>
        {AVATARS.map((a) => (
          <button
            key={a.key}
            type="submit"
            name="avatar"
            value={a.key}
            aria-label={a.label}
            aria-pressed={current === a.key}
            title={a.label}
            style={{
              width: 48,
              height: 48,
              fontSize: 26,
              borderRadius: "50%",
              cursor: "pointer",
              border: current === a.key ? "3px solid #2e7d32" : "1px solid #bbb",
              background: "#fff"
            }}
          >
            {a.emoji}
          </button>
        ))}
      </div>
    </form>
  );
}
