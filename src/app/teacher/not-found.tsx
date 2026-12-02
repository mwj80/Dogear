import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page not found" };

export default function TeacherNotFound() {
  return (
    <main className="center">
      <div className="card" style={{ maxWidth: 420, textAlign: "center" }}>
        <h1>Page not found</h1>
        <p>That page doesn’t exist or you don’t have access to it.</p>
        <Link href="/teacher" className="btn" style={{ display: "inline-block", textDecoration: "none" }}>
          Back to teacher
        </Link>
      </div>
    </main>
  );
}
