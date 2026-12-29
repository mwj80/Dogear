import LoadingSkeleton from "../../loading-skeleton";

// P582: shown while the Funds page loads on the server.
export default function Loading() {
  return <LoadingSkeleton label="Loading funds…" cards={2} />;
}
