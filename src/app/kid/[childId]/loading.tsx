import LoadingSkeleton from "../../loading-skeleton";

// P582: shown while Kid Home loads on the server. The reader under book/[slug] has its own loading file.
export default function Loading() {
  return <LoadingSkeleton label="Loading your books…" cards={3} />;
}
