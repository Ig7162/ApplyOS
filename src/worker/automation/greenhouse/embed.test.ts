import { describe, expect, it } from "vitest";
import { boardFromHtml, boardFromIframeSrc, embedFormUrl, ghJobId } from "./embed";

describe("ghJobId", () => {
  it.each([
    ["https://careers.roblox.com/jobs/8072244?gh_jid=8072244", "8072244"],
    ["https://acme.com/x?a=1&gh_jid=5", "5"],
    ["https://acme.com/x?gh_jid=5x", null],
    ["https://acme.com/x?gh_jid=", null],
    ["http://acme.com/x?gh_jid=5", null],
    ["nope", null],
  ])("%s -> %s", (url, id) => expect(ghJobId(url)).toBe(id));
});

describe("board extraction", () => {
  it("reads an iframe src, including the EU host", () => {
    expect(boardFromIframeSrc("https://job-boards.greenhouse.io/embed/job_app?for=roblox&token=8072244&b=x")).toEqual({ board: "roblox", eu: false });
    expect(boardFromIframeSrc("//boards.eu.greenhouse.io/embed/job_app?token=1&for=acme")).toEqual({ board: "acme", eu: true });
    expect(boardFromIframeSrc("https://evil.com/embed/job_app?for=acme")).toBeNull();
    expect(boardFromIframeSrc("https://job-boards.greenhouse.io/embed/job_app?token=1")).toBeNull();
  });

  it.each([
    ['<script src="https://boards.greenhouse.io/embed/job_board/js?for=acme"></script>', "acme", false],
    ['<a href="https://job-boards.greenhouse.io/embed/job_board?for=a_c-me&amp;x=1">', "a_c-me", false],
    ['{"u":"https:\\/\\/boards.eu.greenhouse.io\\/embed\\/job_app?for=acme"}', "acme", true],
  ])("finds the board in %s", (html, board, eu) => expect(boardFromHtml(html)).toEqual({ board, eu }));

  it("ignores look-alike hosts and pages without an embed URL", () => {
    expect(boardFromHtml("https://evilboards.greenhouse.io/embed/job_app?for=x")).toBeNull();
    expect(boardFromHtml("<p>greenhouse</p>")).toBeNull();
  });

  it("builds the canonical embed URL", () => {
    expect(embedFormUrl({ board: "roblox", eu: false }, "8072244")).toBe("https://job-boards.greenhouse.io/embed/job_app?for=roblox&token=8072244");
    expect(embedFormUrl({ board: "a", eu: true }, "1")).toBe("https://job-boards.eu.greenhouse.io/embed/job_app?for=a&token=1");
  });
});

describe("boardFromHtml with any param order (Coinbase Apply now link)", () => {
  it("reads for= when token comes first, including &amp;", () => {
    const html = '<a href="https://job-boards.greenhouse.io/embed/job_app?token=8431792&amp;for=coinbase&amp;gh_jid=8431792" target="_blank">Apply now</a>';
    expect(boardFromHtml(html)).toEqual({ board: "coinbase", eu: false });
  });
  it("still reads the Roblox order", () => {
    expect(boardFromHtml('src="https://job-boards.greenhouse.io/embed/job_app?for=roblox&token=1"')).toEqual({ board: "roblox", eu: false });
  });
  it("ignores an embed URL without for=", () => {
    expect(boardFromHtml('https://job-boards.greenhouse.io/embed/job_app?token=1')).toBeNull();
  });
});
