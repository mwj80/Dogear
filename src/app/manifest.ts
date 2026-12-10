import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "LitLoot",
    short_name: "LitLoot",
    start_url: "/",
    display: "standalone",
    // P265: the brand red of the logo (was blue #1565c0), also the launch screen's background.
    theme_color: "#d91c22",
    background_color: "#d91c22",
    icons: [
      { src: "/icon.png", sizes: "any", type: "image/png" },
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
    ],
  };
}
