import type { Metadata } from "next";
import { BackLink } from "@/app/back-link";

export const metadata: Metadata = { title: "Page not found" };

export default function TeacherNotFound() {
  return (
    <main className="center">
      <header className="top">
        <BackLink href="/teacher" place="teacher" />
      </header>
      <div className="card" style={{ maxWidth: 420, textAlign: "center" }}>
        <h1>Page not found</h1>
        <p>That page doesn’t exist or you don’t have access to it.</p>
      </div>
    </main>
  );
}
