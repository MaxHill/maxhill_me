import { defineCollection, z } from "astro:content";

const documentation = defineCollection({
  type: "content",
  schema: z.object({
    title: z.string(),
    author: z.string(),
    date: z.coerce.date(),
    tags: z.array(z.string()),
    htmlId: z.string(),
  }),
});

/** syncdb docs. Files in `guide/` and `internals/` become the two parts of /syncdb/docs. */
const syncdb = defineCollection({
  type: "content",
  schema: z.object({
    title: z.string(),
  }),
});

export const collections = {
  documentation,
  syncdb,
};
