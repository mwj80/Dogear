"use client";

import { useRef, useState } from "react";
import { useAssignmentDraft } from "../../../assignment-draft";
import { GOAL_PAGES_NOTE } from "@/lib/goal-pages";
import { removeAssignment, updateAssignment } from "../../../actions";
import { SubmitButton } from "../../../../submit-button";

export function EditForm({
  assignment,
  books,
  gutenbergHits = [],
  hasProgress
}: {
  assignment: {
    id: string;
    title: string;
    criteria_type: string;
    pages: number | null;
    book_id: string;
    due_date: string | null;
  };
  books: { id: string; title: string }[];
  gutenbergHits?: { gutenbergId: number; title: string; author: string }[];
  hasProgress?: boolean;
}) {
  const [goal, setGoal] = useState(
    assignment.criteria_type === "finish_book" ? "finish" : "pages"
  );
  const formRef = useRef<HTMLFormElement>(null);
  useAssignmentDraft("litloot-edit-draft:" + assignment.id, formRef, goal, setGoal);
  function confirmRemove(e: React.FormEvent<HTMLFormElement>) {
    const ok = window.confirm(`Remove ${assignment.title}? Kids will no longer see this assignment.`);
    if (!ok) e.preventDefault();
  }

  return (
    <>
      <form ref={formRef} action={updateAssignment} className="stack">
        <input type="hidden" name="assignment_id" value={assignment.id} />
        <label>
          Title
          <input name="title" required maxLength={60} defaultValue={assignment.title} />
        </label>
        <label>
          Book
          <select name="book_id" defaultValue={assignment.book_id} required>
            {books.map((book) => (
              <option key={book.id} value={book.id}>
                {book.title}
              </option>
            ))}
            {gutenbergHits.length > 0 && (
              <optgroup label="From Project Gutenberg (added to LitLoot when you save)">
                {gutenbergHits.map((hit) => (
                  <option key={hit.gutenbergId} value={`gb:${hit.gutenbergId}`}>
                    {hit.title}{hit.author ? ` — ${hit.author}` : ""}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <label>
          Goal
          <select name="goal" value={goal} onChange={(e) => setGoal(e.target.value)}>
            <option value="finish">Finish the book</option>
            <option value="pages">Read N pages</option>
          </select>
        </label>
        {goal === "pages" && (
          <label>
            Goal pages
            <input
              name="pages"
              type="number"
              min="1"
              max="10000"
              step="1"
              defaultValue={assignment.pages ?? 20}
              required
            />
            <span className="muted" style={{ display: "block", marginTop: "0.25rem" }}>{GOAL_PAGES_NOTE}</span>
          </label>
        )}
        <label>
          Due date
          <input name="due_date" type="date" defaultValue={assignment.due_date ?? ""} />
        </label>
        {hasProgress && (
          <div className="warning" role="alert">
            Students already have reading progress on this book. Changing the book or the goal keeps their reading history, but whether the assignment is done will be recomputed. A new book goes on each student&apos;s reader free, as a class copy (once kids from 3 or more families are in the class).
          </div>
        )}
        <SubmitButton>Save assignment</SubmitButton>
      </form>

      <form action={removeAssignment} onSubmit={confirmRemove} style={{ marginTop: "1.5rem" }}>
        <p className="section-head">Remove</p>
        <p className="muted">Removes this assignment. Kids will no longer see it.</p>
        <input type="hidden" name="assignment_id" value={assignment.id} />
        <button type="submit" className="btn secondary">
          Remove assignment
        </button>
      </form>
    </>
  );
}
