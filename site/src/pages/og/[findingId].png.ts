import type { APIRoute } from "astro";
import type { CaseSummary } from "../../../../src/analysis/lib/case-summary";
import { listFindings } from "../../lib/data";
import { renderFindingOg } from "../../lib/og";

export const prerender = true;

export async function getStaticPaths() {
  return listFindings().map((summary) => ({
    params: { findingId: summary.findingId },
    props: { summary },
  }));
}

export const GET: APIRoute<{ summary: CaseSummary }> = async ({ props }) => {
  const png = await renderFindingOg(props.summary);
  return new Response(png, {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
};
