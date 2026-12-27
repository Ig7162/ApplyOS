import { renderPortfolioHtml, renderReadme } from "@/domain/portfolio";
import { verifySession } from "@/lib/session";
import { loadPortfolio } from "../load";

/** The signed-in user's own files. Nothing here is public: publishing is something the user does themselves. */
export async function GET(req: Request) {
  const { userId } = await verifySession();
  const params = new URL(req.url).searchParams;
  const loaded = await loadPortfolio(userId, { showEmail: params.get("email") === "1", showGpa: params.get("gpa") === "1" });
  if (!loaded) return new Response("Save your profile first.", { status: 404 });
  const readme = params.get("file") === "readme";
  return new Response(readme ? renderReadme(loaded.portfolio) : renderPortfolioHtml(loaded.portfolio), {
    headers: {
      "Content-Type": readme ? "text/markdown; charset=utf-8" : "text/html; charset=utf-8",
      "Content-Disposition": `attachment; filename="${readme ? "README.md" : "portfolio.html"}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
