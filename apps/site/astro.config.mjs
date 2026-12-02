// @ts-check
import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";

// https://astro.build/config
export default defineConfig({
  integrations: [mdx()],
  build: {
    inlineStylesheets: "never",
  },
  vite: {
    server: {
      strictPort: true,
      watch: {
        ignored: ['!**/node_modules/@maxhill/**']
      }
    }
  }
});
