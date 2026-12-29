// Run in Chromium with the same font metrics used for the final print.
async ({assets, book, author, url, affiliation, web}) => {
  const main = document.querySelector("main");
  const all = (node, selector) => [...node.querySelectorAll(selector)];
  const pt = 72 / 96;
  const height = el => el.getBoundingClientRect().height * pt;
  const volumes = all(document, "template[data-key]");
  const included = new Set(volumes.map(t => t.dataset.key));
  const warnings = [], bookmarks = [];
  let pageCount = 0;

  function make(tag, cls = "", text = "") {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    return el;
  }
  function link(target, text, cls) {
    const a = make("a", cls, text);
    a.href = target;
    return a;
  }
  function image(file, cls) {
    const img = make("img", cls);
    img.src = assets + "/" + file;
    img.alt = "";
    return img;
  }

  // Section and glossary anchors are local to each reader page.
  function qualify(root, key) {
    for (const el of all(root, "[id]")) el.id = key + "--" + el.id;
    for (const a of all(root, "a[href]")) {
      const href = a.getAttribute("href");
      const cross = href.match(/^(?:chapters|\.\.)\/([^/]+)\/index\.html(?:#(.+))?$/);
      if (cross) {
        if (included.has(cross[1])) a.href = "#" + cross[1] + (cross[2] ? "--" + cross[2] : "");
        else a.replaceWith(...a.childNodes);
      } else if (href.startsWith("#")) {
        a.href = "#" + key + "--" + href.slice(1);
      }
    }
  }

  function formatFigure(fig, webPage) {
    const cap = fig.querySelector("figcaption");
    if (fig.matches(".diagram")) {
      const art = make("div", "art");
      art.append(fig.querySelector(".book-diagram"));
      const explorer = fig.querySelector(".explorer-link");
      if (explorer) cap.append(link(webPage + explorer.hash, "Open in explorer", "try"));
      fig.replaceChildren(art, cap);
      return;
    }
    all(fig, "button,svg").forEach(el => el.remove());
    const lines = all(fig, ".line");
    if (!lines.length) {
      fig.classList.add("no-source");
      return;
    }
    if (cap) {
      const range = cap.querySelector("a");
      const parts = range.textContent.split(", ");
      range.replaceChildren();
      parts.forEach((part, i) => {
        if (i) range.append(", ");
        range.append(make("span", "", part));
      });
    }
    const longest = Math.max(...lines.map(row => row.textContent.length));
    if (longest > 64 || lines.length > 40) fig.classList.add("long");
    if (longest > 86) fig.classList.add("wide");
    if (lines.length > 43) fig.classList.add("dense");
    for (const row of lines) {
      const text = make("span", "code-text");
      text.append(...row.childNodes);
      row.append(text);
      // Give a wrapped continuation a hanging indent, retaining the original number.
      if (text.textContent.length >= 76) row.classList.add("tight");
    }
  }

  function collect(template) {
    const {key, title, number, art} = template.dataset;
    const root = template.content, blocks = [], answers = [];
    let section;
    function add(el, gap = 7, kind = el.localName) {
      blocks.push({el, gap, kind, section});
    }
    if (key === "cover") {
      add(root.firstElementChild);
      return blocks;
    }
    const head = make("header", "chapter-title");
    const label = make("div");
    label.append(image("press/flourish.svg", "flourish"));
    const chapterUrl = web + key + "/index.html";
    if (number) label.append(link(chapterUrl, "Chapter " + number, "kicker"));
    if (key === "appendix") label.append(make("span", "kicker", "Appendix"));
    label.append(make("h1", "", title));
    head.append(label);
    if (art) head.append(image("illustrations/" + art + ".webp", "drawing"));
    else head.classList.add("centered");
    add(head, 0, "title");

    const intro = root.querySelector(".chapter-intro");
    if (intro) {
      const start = intro.querySelector("p").firstChild;
      const initial = intro.dataset.initial;
      if (initial) {
        start.data = start.data.slice(1);
        intro.querySelector("p").prepend(image("press/initial-" + initial.toLowerCase() + ".svg", "drop"),
                                         make("span", "initial-text", initial));
      }
      if (number) {
        add(intro, 15, "intro");
      } else {
        // Break long unnumbered essays between paragraphs. A divider travels
        // with the paragraph it introduces, even across a page break.
        let divider = false;
        for (const el of [...intro.children]) {
          if (el.matches(".prose-note")) continue;
          if (el.matches("hr")) {
            divider = true;
            continue;
          }
          const block = make("div", "chapter-intro prose");
          if (divider) block.append(image("press/divider.svg", "ornament"));
          block.append(el);
          // Count each note against the page containing its reference.
          for (const ref of all(el, '[role="doc-noteref"]')) {
            block.append(intro.querySelector(ref.hash));
          }
          add(block, divider ? 15 : 9, divider ? "prose-start" : "prose");
          divider = false;
        }
      }
    }
    if (!number) {
      if (!intro) for (const el of [...root.children]) {
        if (el.matches("h2")) section = {name: el.textContent, target: el};
        add(el, el.matches(".part,h2,nav") ? 15 : 7);
      }
      return blocks;
    }

    for (const group of all(root, "section.chapter-section")) {
      if (group.id === "recommended-papers" && answers.length) {
        add(make("h3", "answers", "Answers to the in-text questions"), 15);
        answers.forEach(answer => add(answer, 6, "answer"));
      }
      const heading = group.querySelector("h2");
      const target = make("div", "section-head");
      target.id = group.id;
      target.append(image("press/divider.svg", "ornament"), heading);
      section = {name: heading.querySelector(".heading-text").textContent,
                 number: heading.querySelector(".heading-number").textContent, target};
      add(target, 16, "h2");
      let divider = false;
      for (const el of [...group.children]) {
        if (el.matches("script, link, svg, .visual-problem, aside.lab, #replacement-simulator")) continue;
        if (el.matches("hr")) {
          divider = true;
          continue;
        }
        if (divider) {
          el.classList.add("separated");
          divider = false;
        }
        if (el.matches(".quick-check")) {
          const n = answers.length + 1;
          const answer = el.querySelector("details p");
          const index = number + "." + n;
          el.id = "check-" + n;
          answer.id = "answer-" + n;
          answer.className = "answer";
          answer.prepend(link("#" + el.id, index));
          answers.push(answer);
          el.querySelector("h4").replaceChildren(link("#" + answer.id, "Answer"),
                                                "True or false? ", make("span", "", index));
          el.querySelector("details").remove();
          el.querySelector(".check-choices").remove();
          add(el, 10, "check");
        } else if (el.matches("figure")) {
          formatFigure(el, chapterUrl);
          add(el, el.matches(".diagram") ? 11 : 9);
        } else if (el.matches("h3,h4")) {
          add(el, el.matches("h3") ? 14 : 10);
        } else if (el.matches("aside.blockquote-callout")) {
          add(el, 12, "questions");
        } else if (el.matches(".table-wrap")) {
          const table = el.querySelector("table");
          const rows = table.tBodies[0].rows;
          if (rows[0]?.cells[0]?.textContent.startsWith("```")) {
            // Side-by-side C++ comparisons have a fence in each column.
            table.classList.add("code-columns");
            rows[rows.length-1].remove();
            rows[0].remove();
          }
          add(el, 10, "table");
        } else if (el.matches("p,ol,ul")) {
          if (group.id === "recommended-papers" && el.querySelector("a")) el.classList.add("reading-title");
          if (group.id === "recommended-papers" && el.querySelector("em")) el.classList.add("reading-author");
          if (group.id === "key-terms") el.classList.add("term");
          add(el, el.matches(".reading-author") ? 1.5 : el.matches(".term") ? 5 : 7);
        } else throw Error("Unhandled print element in " + key + ": " + el.outerHTML.slice(0, 100));
      }
    }
    return blocks;
  }

  // Measure before pagination. Keep captions aligned with the first highlighted
  // line, even if earlier lines wrap or the caption needs to move up to fit.
  const units = volumes.map(template => {
    const blocks = collect(template);
    const {key, number} = template.dataset;
    const frame = make("section", "measure chapter-section " + (number ? "chapter" : key));
    frame.append(...blocks.map(b => b.el));
    if (key !== "cover" && key !== "contents") qualify(frame, key);
    main.append(frame);
    return {...template.dataset, blocks, frame};
  });
  document.body.offsetHeight;
  await Promise.all([...document.images].map(img => img.decode()));
  await document.fonts.ready;
  const wideTables = all(main, ".table-wrap").filter(el => el.scrollWidth > el.clientWidth);
  wideTables.forEach(el => el.classList.add("compact"));
  const offsets = all(main, "figure:has(.line.focus):has(figcaption):not(.wide)").map(fig => {
    const cap = fig.querySelector("figcaption");
    const top = fig.querySelector(".line.focus").getBoundingClientRect().top;
    const box = fig.querySelector(".listing").getBoundingClientRect();
    return [cap, Math.max(0, Math.min((top - box.top) * pt, box.height * pt - height(cap)))];
  });
  offsets.forEach(([cap, top]) => cap.style.marginTop = top + "pt");

  // Compute page breaks over complete blocks. Minimize unused space across the
  // whole chapter, while keeping headings and short lead-ins with their examples.
  const heading = b => ["title","h2","h3","h4"].includes(b?.kind);
  function paginate({blocks, key}) {
    const n = blocks.length, cost = Array(n + 1).fill(Infinity), end = [];
    cost[n] = 0;
    blocks.forEach((b, i) => {
      const prev = blocks[i-1];
      b.height = height(b.el);
      if (prev?.kind === "h2") b.gap = 8;
      if (["h3","h4"].includes(prev?.kind)) b.gap = 5.5;
      if (prev?.kind === "title") b.gap = 15;
      if (["figure","table"].includes(prev?.kind) && b.kind === "p") b.gap = 9.5;
      if (b.height > 676) warnings.push([key, b.kind, b.height, b.el.textContent.slice(0,50)]);
    });
    // Keep the epilogue's closing example together if it fits on a fresh page.
    const closing = key === "epilogue" ? blocks.findLastIndex(b => b.kind === "prose-start") : -1;
    for (let i = n-1; i >= 0; --i) {
      let space = i === 0 ? 691 : 676;
      for (let j = i; j < n; ++j) {
        const b = blocks[j], next = blocks[j+1];
        space -= b.height + (j === i ? 0 : b.gap);
        if (space < 0 && j !== i) break;
        if (next && heading(b) && b.height + next.gap + next.height <= 676) continue;
        if (next && j >= closing && closing > i && end[closing] === n) continue;
        let score = cost[j+1] + 10000 + space ** 2 * (next ? 1 : .12);
        // A prose divider starts a section just as a numbered heading does.
        if (next?.kind === "prose-start" || next?.kind === "h2") score -= 2500;
        else if (heading(next)) score -= 1150;
        if (["check","questions"].includes(next?.kind)) score += 2350;
        if (next && b.kind === "p" && ["figure","table","ol","ul"].includes(next.kind))
          score += b.height < 85 ? 60000 : 9000;
        if (next?.el.matches(".reading-author") || next?.kind === "answer") score += 200000;
        if (next && b.el.matches(".reading-author")) score += 200000;
        if (score < cost[i]) { cost[i] = score; end[i] = j + 1; }
      }
    }
    if (!end[0]) throw Error("Cannot paginate " + key);
    return end;
  }

  const sheets = document.createDocumentFragment();
  for (const unit of units) {
    const {key, number, title, blocks, backing} = unit;
    const end = paginate(unit);
    for (let i = 0; i < blocks.length; i = end[i]) {
      const k = ++pageCount;
      const seg = blocks.slice(i, end[i]), section = seg[0].section;
      const sheet = make("div", "sheet");
      if (!i) sheet.id = key;
      if (i) {
        const run = make("div", "running");
        run.append(link("#contents", book), link("#" + key, number ? "Chapter " + number : title));
        if (section) {
          const ref = link("#" + section.target.id, section.name);
          if (section.number) ref.prepend(make("span", "sec", section.number), " ");
          run.append(ref);
        }
        sheet.append(run);
      }
      const page = make("section", "chapter-section " + (number ? "chapter" : key));
      sheet.append(page);
      if (key !== "cover") {
        const foot = make("div", "folio");
        if (!i && number) {
          const credit = make("span", "credit");
          credit.append(link(url, author), make("span", "separator", "·"), affiliation,
                        make("span", "separator", "·"), "BuzzDB " + backing);
          foot.append(credit);
        } else {
          foot.append(link("#" + (i && number ? key : "contents"), i && number ? title : book));
        }
        foot.append(link("#contents", String(k), "num"));
        sheet.append(foot);
      }
      const used = seg.reduce((sum, b, j) => sum + b.height + (j ? b.gap : 0), 0);
      const extra = end[i] === blocks.length ? 0 :
        Math.min(1.65, Math.max(0, ((i ? 676 : 691) - used - 6) / Math.max(1, seg.length-1)));
      seg.forEach((b,j) => {
        b.el.style.marginTop = (j ? b.gap + extra : 0) + "pt";
        page.append(b.el);
      });
      // Move the measured notes below the last paragraph on this sheet.
      if (!number) page.append(...all(page, ".prose-note"));
      sheet.dataset.page = k;
      sheets.append(sheet);
    }
  }
  main.replaceChildren(sheets);
  for (const a of all(main, ".entry")) {
    a.querySelector("b").textContent = document.getElementById(a.hash.slice(1)).dataset.page;
  }
  await document.fonts.ready;
  const ids = new Set();
  for (const el of all(main, "[id]")) {
    if (ids.has(el.id)) warnings.push(["duplicate", el.id]);
    ids.add(el.id);
  }
  for (const a of all(main, "a[href]")) {
    if (a.getAttribute("href").startsWith("#") ? !ids.has(a.hash.slice(1)) : a.protocol !== "https:")
      warnings.push(["link", a.getAttribute("href")]);
  }
  for (const sheet of main.children) {
    const n = Number(sheet.dataset.page), page = sheet.querySelector(".chapter-section");
    const top = sheet.getBoundingClientRect().top;
    const bottom = (page.getBoundingClientRect().bottom - top)*pt;
    if (sheet.querySelector(".running") && height(sheet.querySelector(".running")) > 30) warnings.push([n, "running head"]);
    if (bottom > 735) warnings.push([n,"bottom",bottom]);
    for (const el of all(sheet, ".chapter-section, .chapter-section > *, .line, .code-text, .symbol, .code-head, pre, .table-wrap, .running, figcaption")) {
      if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2)
        warnings.push([n,el.className,el.scrollWidth-el.clientWidth,el.textContent.slice(0,55)]);
    }
    if (sheet.id) {
      const unit = units.find(u=>u.key===sheet.id);
      const prefix = unit.number ? "Chapter " + unit.number + ". " : "";
      bookmarks.push([1, prefix + unit.title, n, 0, unit.part]);
    }
    for (const h of all(page, ":scope > h2, :scope > .section-head h2, :scope > h3, :scope > h4")) {
      const level = Number(h.tagName[1]);
      const label = h.querySelector(".heading-number")
          ? h.querySelector(".heading-number").textContent + " " + h.querySelector(".heading-text").textContent
          : h.textContent;
      const dest = h.closest(".section-head") || h;
      bookmarks.push([level, label, n, Math.round((dest.getBoundingClientRect().top - top)*pt - 12)]);
    }
  }
  return {pageCount, bookmarks, warnings};
}
