import LoadingSkeleton from "../../../loading-skeleton";

// P359: shown while this page loads on the server (it never wraps a reader route).
export default function Loading() {
  return <LoadingSkeleton label="Loading your kid's page…" cards={2} />;
}
