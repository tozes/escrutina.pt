/**
 * Serves the prebuilt omnibox index as a static asset. The Omnibox
 * component lazy-fetches this on first focus.
 */
import type { APIRoute } from "astro";
import { getSearchIndex } from "../lib/data";

export const prerender = true;

export const GET: APIRoute = () => {
  return new Response(JSON.stringify(getSearchIndex()), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
};
