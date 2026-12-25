const catalogPath = /^\/(?<bookId>\d+)\/(?:p-(?<page>\d+)\.html)?$/;
const chapterPath = /^\/(?<bookId>\d+)\/(?<chapterId>\d+)(?:-(?<page>\d+))?\.html$/;

/**
 * Returns the plugin metadata. The host calls this before reading any page.
 * @returns {{schemaVersion: number, id: string, version: string, name: string, origins: string[]}}
 * `schemaVersion` is the interface version, `id` is the stable plugin ID, `version` is
 * the plugin release, `name` is its display name, and `origins` lists exact allowed site origins.
 */
export function getPluginInfo() {
  return {
    schemaVersion: 1,
    id: "example.reading",
    version: "1.0.0",
    name: "Example Website Plugin",
    origins: ["https://example.com"]
  };
}

/**
 * Detects the type of the currently loaded page from its DOM.
 * @param {PageContext} context The page currently open in the browser.
 * @returns {Promise<{type: "chapter" | "catalog" | "details", bookURL: string | null} | null>}
 * `type` identifies the loaded page. `bookURL` is the absolute details URL, or null when unknown.
 * Returns null if the page is unsupported.
 */
export async function detectPage(context) {
  const type = await context.runPageScript(() => {
    const chapterText = document.querySelector(".con p")?.textContent.trim();
    const chapterNavigation = document.querySelector(".prenext");

    if (chapterText && chapterNavigation) return "chapter";
    if (document.querySelector("#list li a[href]")) return "catalog";
    if (document.querySelector(".itemtxt h1 a")) return "details";
    return null;
  });
  if (!type) return null;

  const route = catalogPath.exec(context.url.pathname) ?? chapterPath.exec(context.url.pathname);
  const bookId = route?.groups.bookId;
  return { type, bookURL: bookId ? new URL("/" + bookId + "/", context.url).href : null };
}

/**
 * Reads metadata directly from the book's details page.
 * @param {PageContext} context The details page already loaded from PageInfo.bookURL.
 * @returns {Promise<{id: string, title: string, author: string | null, intro: string | null, coverURL: string | null, catalogURL: string} | null>}
 * `id` identifies the same book across entry pages, and `title` is its display name.
 * `author`, `intro` and `coverURL` hold optional metadata. `catalogURL` opens the first directory page.
 * Returns null if the page has no book title.
 */
export async function getBookInfo(context) {
  const book = catalogPath.exec(context.url.pathname)?.groups;
  if (!book || book.page) return null;

  const info = await context.runPageScript(() => ({
    title: document.querySelector(".itemtxt h1 a")?.textContent.trim() || null,
    author: document.querySelector(".itemtxt a[href*='/zuozhe/']")?.textContent.trim()
      .replace(/^作者\s*[:：]\s*/, "") || null,
    intro: document.querySelector("h2.op + .des")?.textContent.trim() || null,
    cover: document.querySelector(".item img[src]")?.getAttribute("src") || null
  }));

  if (!info.title) return null;
  return {
    id: book.bookId,
    title: info.title,
    author: info.author,
    intro: info.intro,
    coverURL: context.resolveURL(info.cover),
    catalogURL: new URL("/" + book.bookId + "/", context.url).href
  };
}

/**
 * Reads catalog pages in order and discards duplicate chapters.
 * @param {PageContext} context The already loaded first catalog page.
 * @returns {Promise<{id: string, title: string, url: string}[]>} Chapter entries in reading order,
 * each with a stable `id`, display `title`, and first-page `url`. Returns an empty array for a non-catalog URL.
 * If a later page fails, returns the entries already read.
 */
export async function getCatalogs(context) {
  const book = catalogPath.exec(context.url.pathname)?.groups;
  if (!book) return [];

  const chapters = [];
  const seen = new Set();
  let expectedPage = Number(book.page ?? 1);
  let page = context;

  try {
    while (true) {
      const current = catalogPath.exec(page.url.pathname)?.groups;
      if (current?.bookId !== book.bookId || Number(current.page ?? 1) !== expectedPage) break;

      const { items, nextLink } = await page.runPageScript(() => ({
        items: Array.from(document.querySelectorAll("#list li a[href]"), link => ({
          title: link.textContent.trim(),
          href: link.getAttribute("href")
        })),
        nextLink: document.querySelector("#pages a.gr[href]")?.getAttribute("href") || null
      }));

      const before = chapters.length;
      for (const { title, href } of items) {
        const url = page.resolveURL(href);
        if (!title || !url) continue;

        const address = new URL(url);
        const chapter = chapterPath.exec(address.pathname)?.groups;
        if (address.origin !== context.url.origin || chapter?.bookId !== book.bookId) continue;
        if (chapter.page || seen.has(chapter.chapterId)) continue;

        seen.add(chapter.chapterId);
        chapters.push({ id: chapter.chapterId, title, url });
      }
      if (chapters.length === before) break;
      if (!nextLink) return chapters;

      const nextURL = page.resolveURL(nextLink);
      const next = nextURL && catalogPath.exec(new URL(nextURL).pathname)?.groups;
      expectedPage++;
      if (next?.bookId !== book.bookId || Number(next.page ?? 1) !== expectedPage) break;
      page = await page.openPage(nextURL);
    }
  } catch (error) {
    if (error.name === "AbortError") throw error;
  }
  return chapters;
}

/**
 * Reads and combines all pages of a single chapter.
 * @param {PageContext} context A loaded page within the chapter, including a continuation page.
 * @returns {Promise<{id: string, url: string, title: string, paragraphs: string[]} | null>}
 * `id` identifies the chapter, `url` points to its first page, `title` is its heading, and
 * `paragraphs` contains the available text in reading order. Returns null for a non-chapter URL.
 * If a later page fails, returns the paragraphs already read.
 */
export async function getChapterContent(context) {
  const chapter = chapterPath.exec(context.url.pathname)?.groups;
  if (!chapter) return null;

  const url = new URL(chapter.chapterId + ".html", context.url).href;
  const result = { id: chapter.chapterId, url, title: "", paragraphs: [] };
  let expectedPage = 1;
  let page = context;

  try {
    if (Number(chapter.page ?? 1) > 1) page = await context.openPage(url);

    while (true) {
      const current = chapterPath.exec(page.url.pathname)?.groups;
      if (current?.bookId !== chapter.bookId || current.chapterId !== chapter.chapterId ||
          Number(current.page ?? 1) !== expectedPage) break;

      const { title, paragraphs, nextLink } = await page.runPageScript(() => ({
        title: document.querySelector("h1")?.textContent.trim() || "",
        paragraphs: Array.from(document.querySelectorAll(".con p"), p => p.textContent.trim())
          .filter(Boolean),
        nextLink: Array.from(document.querySelectorAll(".prenext a[href]"))
          .find(link => link.textContent.trim() === "下一页")?.getAttribute("href") || null
      }));
      if (!paragraphs.length) break;

      result.title ||= title;
      result.paragraphs.push(...paragraphs);
      expectedPage++;

      if (!nextLink) return result;

      const nextURL = page.resolveURL(nextLink);
      const next = nextURL && chapterPath.exec(new URL(nextURL).pathname)?.groups;
      if (next?.bookId !== chapter.bookId || next.chapterId !== chapter.chapterId ||
          Number(next.page ?? 1) !== expectedPage) break;
      page = await page.openPage(nextURL);
    }
  } catch (error) {
    if (error.name === "AbortError") throw error;
  }
  return result;
}

/**
 * @typedef {object} PageContext
 * @property {URL} url The final URL of the currently loaded page, after redirects.
 * @property {(href: string | null) => string | null} resolveURL Resolves a link against the page's base URL. Returns null for a missing or unsupported link.
 * @property {(fn: Function, args?: object) => Promise<any>} runPageScript Runs a self-contained page function with JSON-compatible arguments and returns its result.
 * @property {(url: string) => Promise<PageContext>} openPage Loads a page and returns a new context for that page.
 */
