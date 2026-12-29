import LoadingSkeleton from "../loading-skeleton";

// P582: shown while the parent dashboard loads on the server. Reader routes under /parent/read have their own loading file.
export default function Loading() {
  return <LoadingSkeleton label="Loading your dashboard…" cards={3} />;
}
