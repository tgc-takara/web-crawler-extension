document.addEventListener("DOMContentLoaded", async () => {
  const urlInput = document.getElementById("url");
  const depthSelect = document.getElementById("depth");
  const delaySelect = document.getElementById("delay");
  const crawlBtn = document.getElementById("crawl-btn");
  const progressSection = document.getElementById("progress-section");
  const progressFill = document.getElementById("progress-fill");
  const progressText = document.getElementById("progress-text");
  const resultSection = document.getElementById("result-section");
  const zipBtn = document.getElementById("zip-btn");
  const copyBtn = document.getElementById("copy-btn");
  const pageList = document.getElementById("page-list");

  // Auto-fill current tab URL
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url && /^https?:/.test(tab.url)) {
    urlInput.value = tab.url;
  }

  let crawledPages = []; // { url, title, markdown }
  let abortRequested = false;

  crawlBtn.addEventListener("click", () => {
    if (abortRequested) return;
    if (crawlBtn.dataset.state === "crawling") {
      abortRequested = true;
      crawlBtn.textContent = "Stopping...";
      crawlBtn.disabled = true;
    } else {
      startCrawl();
    }
  });
  zipBtn.addEventListener("click", () => downloadZip());
  copyBtn.addEventListener("click", () => copyToClipboard());

  // --- BFS Crawl ---

  async function startCrawl() {
    const startUrl = urlInput.value.trim();
    if (!startUrl) return;

    const maxDepth = parseInt(depthSelect.value, 10);
    const delay = parseInt(delaySelect.value, 10);

    crawledPages = [];
    abortRequested = false;
    crawlBtn.dataset.state = "crawling";
    crawlBtn.textContent = "Stop";
    crawlBtn.classList.remove("primary");
    crawlBtn.classList.add("stop");
    resultSection.classList.add("hidden");
    progressSection.classList.remove("hidden");
    updateProgress(0, 0);

    const startOrigin = new URL(startUrl).origin;
    const startPath = new URL(startUrl).pathname;
    const visited = new Set();
    const queue = [{ url: normalizeUrl(startUrl), depth: 0 }];
    visited.add(normalizeUrl(startUrl));

    while (queue.length > 0) {
      if (abortRequested) break;
      const { url, depth } = queue.shift();

      try {
        const html = await fetchPage(url);
        const { title, markdown, links } = processPage(html, url);
        crawledPages.push({ url, title, markdown });
        updateProgress(crawledPages.length, crawledPages.length + queue.length);

        if (depth < maxDepth) {
          for (const link of links) {
            const normalized = normalizeUrl(link);
            if (!visited.has(normalized) && isSameScope(normalized, startOrigin, startPath) && isLikelyHtml(normalized)) {
              visited.add(normalized);
              queue.push({ url: normalized, depth: depth + 1 });
            }
          }
        }

        if (queue.length > 0) {
          await sleep(delay);
        }
      } catch (e) {
        console.warn(`Failed to fetch: ${url}`, e);
      }
    }

    crawlBtn.dataset.state = "";
    crawlBtn.disabled = false;
    crawlBtn.textContent = "Crawl";
    crawlBtn.classList.remove("stop");
    crawlBtn.classList.add("primary");
    if (abortRequested) {
      progressText.textContent = `Stopped. ${crawledPages.length} pages fetched.`;
    }
    showResults();
  }

  function normalizeUrl(url) {
    try {
      const u = new URL(url);
      u.hash = "";
      // Remove trailing slash for consistency, except root
      if (u.pathname !== "/" && u.pathname.endsWith("/")) {
        u.pathname = u.pathname.slice(0, -1);
      }
      return u.href;
    } catch {
      return url;
    }
  }

  const NON_HTML_EXTENSIONS = /\.(pdf|png|jpe?g|gif|svg|webp|ico|mp4|mp3|wav|zip|tar|gz|rar|7z|css|js|woff2?|ttf|eot|xml|json|csv|xlsx?|docx?|pptx?)(\?|$)/i;

  function isLikelyHtml(url) {
    try {
      return !NON_HTML_EXTENSIONS.test(new URL(url).pathname);
    } catch {
      return false;
    }
  }

  function isSameScope(url, origin, basePath) {
    try {
      const u = new URL(url);
      return u.origin === origin && u.pathname.startsWith(basePath);
    } catch {
      return false;
    }
  }

  async function fetchPage(url) {
    const resp = await fetch(url, { credentials: "omit" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const contentType = resp.headers.get("content-type") || "";
    if (!contentType.includes("text/html")) throw new Error("Not HTML");
    return await resp.text();
  }

  // --- HTML Processing & Markdown Conversion ---

  function processPage(html, url) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");

    // Fix relative URLs
    const base = doc.createElement("base");
    base.href = url;
    doc.head.prepend(base);

    const title = doc.title || url;

    // Extract links before removing noise
    const links = [];
    doc.querySelectorAll("a[href]").forEach((a) => {
      try {
        const href = new URL(a.getAttribute("href"), url).href;
        if (/^https?:/.test(href)) links.push(href);
      } catch { /* ignore invalid URLs */ }
    });

    // Remove noise elements
    const noiseSelectors = [
      "script", "style", "noscript", "iframe", "svg",
      "nav", "header", "footer",
      "[role='navigation']", "[role='banner']", "[role='contentinfo']",
      ".sidebar", ".menu", ".nav", ".advertisement", ".ad",
    ];
    noiseSelectors.forEach((sel) => {
      doc.querySelectorAll(sel).forEach((el) => el.remove());
    });

    // Get main content: prefer <main> or <article>, fallback to <body>
    const content = doc.querySelector("main") || doc.querySelector("article") || doc.body;

    // Convert to Markdown
    const turndown = new TurndownService({
      headingStyle: "atx",
      codeBlockStyle: "fenced",
    });
    let markdown = turndown.turndown(content?.innerHTML || "");

    // Prepend title and source URL
    markdown = `# ${title}\n\nSource: ${url}\n\n---\n\n${markdown}`;

    return { title, markdown, links };
  }

  // --- Output ---

  function updateProgress(done, total) {
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    progressFill.style.width = `${pct}%`;
    progressText.textContent = `${done} pages fetched`;
  }

  function showResults() {
    if (crawledPages.length === 0) {
      progressText.textContent = "No pages found.";
      return;
    }
    resultSection.classList.remove("hidden");
    pageList.innerHTML = "";
    for (const page of crawledPages) {
      const li = document.createElement("li");
      li.textContent = page.title;
      li.title = page.url;
      pageList.appendChild(li);
    }
  }

  async function downloadZip() {
    const zip = new JSZip();

    // Index file
    const indexLines = ["# Crawl Index\n"];
    crawledPages.forEach((page, i) => {
      const filename = pageFilename(page.url, i);
      indexLines.push(`- [${page.title}](${filename})`);
      zip.file(filename, page.markdown);
    });
    zip.file("index.md", indexLines.join("\n"));

    const blob = await zip.generateAsync({ type: "blob" });
    const dataUrl = await blobToDataUrl(blob);

    chrome.downloads.download({
      url: dataUrl,
      filename: "crawl-result.zip",
      saveAs: true,
    });
  }

  function pageFilename(url, index) {
    try {
      const u = new URL(url);
      let path = u.pathname.replace(/^\/|\/$/g, "").replace(/\//g, "_");
      if (!path) path = "index";
      return `${String(index).padStart(3, "0")}_${path}.md`;
    } catch {
      return `${String(index).padStart(3, "0")}_page.md`;
    }
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result);
      reader.readAsDataURL(blob);
    });
  }

  async function copyToClipboard() {
    const combined = crawledPages.map((p) => p.markdown).join("\n\n---\n\n");
    await navigator.clipboard.writeText(combined);
    const original = copyBtn.textContent;
    copyBtn.textContent = "Copied!";
    setTimeout(() => { copyBtn.textContent = original; }, 1500);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
});
