import LoadingSkeleton from "../../../loading-skeleton";

// P582: shown while the new-reward page loads on the server.
export default function Loading() {
  return <LoadingSkeleton label="Loading the reward form…" cards={2} />;
}
