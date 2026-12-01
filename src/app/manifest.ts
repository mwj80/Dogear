import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "LitLoot",
    short_name: "LitLoot",
    start_url: "/",
    display: "standalone",
    theme_color: "#1565c0",
    icons: [{ src: "/icon.png", sizes: "any", type: "image/png" }],
  };
}
