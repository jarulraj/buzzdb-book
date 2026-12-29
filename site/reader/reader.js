const $ = selector => document.querySelector(selector);
const $$ = selector => Array.from(document.querySelectorAll(selector));
const narrow = matchMedia("(max-width: 900px)");
const toggle = $("#toggle");
const rail = $("#rail");
const search = $("#search");
const contents = $("#contents");
const appendix = $("#appendix");
const outline = $("#outline");
const chapterLink = $('.toc-chapter[aria-current="page"]');
let current = $('#outline .appendix-link[aria-current="page"]');

$$(".quick-check").forEach(check => {
  const choices = check.querySelector(".check-choices");
  const details = check.querySelector("details");
  const answer = details.querySelector("p");
  const result = document.createElement("div");
  result.setAttribute("role", "status");
  details.replaceWith(result);
  choices.hidden = false;
  for (const button of choices.children) {
    button.addEventListener("click", () => {
      for (const option of choices.children) {
        option.setAttribute("aria-pressed", String(option === button));
      }
      const correct = button.dataset.choice === check.dataset.answer;
      const feedback = answer.cloneNode(true);
      feedback.querySelector("strong").textContent = correct
        ? "Correct."
        : "The answer is " + check.dataset.answer + ".";
      result.replaceChildren(feedback);
    });
  }
});

const contribution = $("#contribute");
if (location.protocol === "https:") {
  const report = contribution.querySelector('a[href*="/issues/new"]');
  const url = new URL(report.href);
  url.searchParams.set("body", url.searchParams.get("body").replace(/^Page: .*/, "Page: " + location.href.split("#")[0]));
  report.href = url;
}
if (location.protocol === "file:" && contribution.hasAttribute("data-local")) {
  // Keep the GitHub destinations copyable, but don't send a local preview to a 404.
  const preview = document.createElement("p");
  preview.className = "local-preview";
  preview.setAttribute("role", "status");
  const source = document.createElement("a");
  source.href = ($("#chapter") ? "../../../../" : "../../") + contribution.dataset.source;
  source.textContent = contribution.dataset.source;
  source.target = "_blank";
  source.rel = "noopener";
  contribution.querySelector("nav").addEventListener("click", event => {
    if (!event.target.closest("a") || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    preview.replaceChildren("This revision is local. GitHub links are pending publication. ", source);
    contribution.append(preview);
    preview.scrollIntoView({ block: "nearest" });
  });
}

// Scroll only the outline, never the page (including when landing on a deep link).
function revealLocation(entering = false) {
  if (rail.hidden || outline.hidden || !current) return;
  const bounds = outline.getBoundingClientRect();
  if (entering && chapterLink?.getClientRects().length) {
    const chapter = chapterLink.closest(".group");
    const part = chapter.closest(".chapters").previousElementSibling;
    const top = chapter.getBoundingClientRect().top;
    if (top < bounds.top || top > bounds.top + bounds.height / 3) {
      const start = top - part.getBoundingClientRect().top <= bounds.height / 3
        ? part : chapter.previousElementSibling || chapter;
      outline.scrollTop += start.getBoundingClientRect().top - bounds.top - 4;
    }
  }
  if (!current.getClientRects().length) return;
  const rect = current.getBoundingClientRect();
  const header = chapterLink?.parentElement.offsetHeight || 0;
  if (rect.top < bounds.top + header || rect.bottom > bounds.bottom) {
    outline.scrollTop += rect.top - bounds.top - bounds.height / 3;
  }
}

function setRail(open) {
  rail.hidden = !open;
  toggle.setAttribute("aria-expanded", String(open));
  $(".scrim").hidden = !open || !narrow.matches;
  $("main").inert = narrow.matches && open;
  if (open) revealLocation(true);
}

setRail(!narrow.matches);
narrow.addEventListener("change", () => setRail(!narrow.matches));
toggle.onclick = () => setRail(rail.hidden);
$(".scrim").onclick = () => setRail(false);
rail.addEventListener("click", event => {
  if (narrow.matches && event.target.closest("a")) setRail(false);
});

function expand(button, open) {
  button.setAttribute("aria-expanded", String(open));
  document.getElementById(button.getAttribute("aria-controls")).hidden = !open;
}
for (const button of $$(".topic button")) {
  button.onclick = () => expand(button, button.getAttribute("aria-expanded") !== "true");
}

if (contents) {
  const all = $("#all-sections");
  const buttons = $$(".book-row button");
  function updateAll() {
    all.querySelector("span").textContent = buttons.every(b => b.ariaExpanded === "true") ? "Collapse all" : "Expand all";
  }
  for (const button of buttons) {
    button.onclick = () => {
      expand(button, button.ariaExpanded !== "true");
      updateAll();
    };
  }
  if (buttons.length) {
    all.onclick = () => {
      const open = buttons.some(b => b.ariaExpanded !== "true");
      for (const button of buttons) expand(button, open);
      updateAll();
    };
  } else if (all) {
    all.hidden = true;
  }
}

const locations = $$(contents ? ".contents-nav .topic a" : ".chapter-sections .group a")
  .map(link => [link, document.getElementById(link.hash.slice(1))]);
const sections = $$(".chapter-sections .topic a");
const mast = $(".mast");

function sectionNavigation(group) {
  const index = sections.indexOf(group.querySelector(".topic a"));
  const [number, name] = sections[index].children;
  $("#section-nav .section-number").textContent = number.textContent;
  $("#section-nav .section-name").textContent = name.textContent;
  for (const [id, target] of [["previous-section", sections[index - 1]], ["next-section", sections[index + 1]]]) {
    const arrow = document.getElementById(id);
    arrow.setAttribute("aria-disabled", String(!target));
    arrow.title = arrow.getAttribute("aria-label");
    if (target) {
      arrow.href = target.hash;
      arrow.title += ": " + Array.from(target.children, span => span.textContent).join(" ");
    } else {
      arrow.removeAttribute("href");
    }
  }
}

function locate() {
  if (!locations.length) return;
  const readingLine = mast.offsetHeight + 48;
  // The final part can be shorter than the viewport and never reach the header.
  const bottom = contents && scrollY + innerHeight >= document.documentElement.scrollHeight - 1;
  const [link] = bottom
    ? locations.find(([a, t]) => a.hash === location.hash && t.getBoundingClientRect().top >= 80) || locations.at(-1)
    : locations.findLast(([,target]) => target.getBoundingClientRect().top <= readingLine) || locations[0];
  if (link === current) return;
  const entering = !current;
  const group = link.closest(".group");
  if (!contents && current?.closest(".group") !== group) {
    if (current) expand(current.closest(".group").querySelector("button"), false);
    sectionNavigation(group);
  }
  current?.removeAttribute("aria-current");
  current = link;
  current.setAttribute("aria-current", "location");
  expand(group.querySelector("button"), true);
  revealLocation(entering);
}
window.addEventListener("scroll", locate, {passive: true});
window.addEventListener("load", locate);
window.addEventListener("hashchange", locate);
window.addEventListener("resize", locate);
locate();

for (const figure of $$("figure[id]:has(.file)")) {
  const link = document.createElement("a");
  link.href = "#" + figure.id;
  link.append(figure.querySelector(".file svg").cloneNode(true),
              figure.querySelector(".file").textContent);
  const symbol = document.createElement("span");
  const fullName = figure.querySelector(".symbol").textContent;
  const range = figure.querySelector("figcaption a").textContent;
  symbol.textContent = fullName.split("::").at(-1);
  link.title = [link.textContent, fullName, range].join(" : ");
  link.setAttribute("aria-label", link.title);
  link.append(symbol);
  $("#examples").append(link);
  $("#examples").hidden = false;
}

for (const heading of $$(".chapter-section > :is(h3,h4)")) {
  if (heading.querySelector(".heading-text")?.textContent !== "Check Your Understanding") continue;
  const box = document.createElement("aside");
  box.className = "exercise";
  heading.before(box);
  box.append(heading);
  while (box.nextElementSibling?.matches("ol,p,ul")) box.append(box.nextElementSibling);
}

const baseSize = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--size"));
function setSize(step) {
  const size = baseSize + 2 * step;
  document.documentElement.style.setProperty("--size", size + "px");
  $("#reset").textContent = Math.round(size / baseSize * 100) + "%";
  $("#smaller").disabled = step <= -1;
  $("#larger").disabled = step >= 2;
  $("#smaller").onclick = () => setSize(step - 1);
  $("#larger").onclick = () => setSize(step + 1);
}
setSize(0);
$("#reset").onclick = () => setSize(0);
const settings = $$(".actions > button[aria-controls]");
for (const button of settings) {
  button.onclick = () => {
    for (const control of settings) {
      expand(control, control === button && control.ariaExpanded !== "true");
    }
  };
}
document.addEventListener("click", event => {
  if (!event.target.closest(".actions > button, .reader-options")) {
    for (const button of settings) expand(button, false);
  }
});

// The first option in each group is the default, including for stale preferences.
for (const key of ["accent", "flourish"]) {
  const options = $$(`#appearance button[data-${key}]`);
  const storageKey = "buzzdb." + key;
  function select(value) {
    const selected = options.find(button => button.dataset[key] === value) || options[0];
    document.documentElement.dataset[key] = selected.dataset[key];
    for (const button of options) button.setAttribute("aria-pressed", String(button === selected));
  }
  select(document.documentElement.dataset[key]);
  for (const button of options) {
    button.onclick = () => {
      select(button.dataset[key]);
      try {
        localStorage.setItem(storageKey, button.dataset[key]);
      } catch { /* The current page still reflects the selection. */ }
      expand($("#palette"), false);
      $("#palette").focus();
    };
  }
  // Keep chapters already open in other tabs in sync, including after a reset.
  window.addEventListener("storage", event => {
    if (event.storageArea === localStorage && (event.key === storageKey || event.key === null)) select(event.newValue);
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) {
      try { select(localStorage.getItem(storageKey)); } catch {}
    }
  });
}

const blocks = appendix ? $$(".term") : contents ? $$(".book-part a")
  : $$(".chapter-intro p, .chapter-section > :is(h2,h3,h4,p), .chapter-section li, figure, .chapter-section aside p, .chapter-section tr");
const results = $("#matches nav");
function find() {
  const query = search.value.trim().toLowerCase();
  $("#matches").hidden = !query;
  outline.hidden = Boolean(query);
  results.replaceChildren();
  CSS.highlights?.delete("found");
  if (!query) {
    revealLocation(true);
    return;
  }
  $("#matches").scrollTop = 0;
  function rank(term) {
    const name = term.querySelector("h3").textContent.toLowerCase();
    return name === query ? 0 : name.startsWith(query) ? 1 : name.includes(query) ? 2 : 3;
  }
  const candidates = appendix ? [...blocks].sort((a, b) => rank(a) - rank(b)) : blocks;
  for (const block of candidates) {
    // Closed outlines are searchable too. Keep the number separate from the title.
    const source = contents && block.children.length
      ? Array.from(block.children, child => child.textContent).join(" ") : block.innerText;
    const text = source.replace(/\s+/g, " ").trim();
    const start = text.toLowerCase().indexOf(query);
    if (start < 0) continue;
    const link = document.createElement("a");
    link.href = contents ? block.href : "#" + block.closest("[id]").id;
    const hit = document.createElement("mark");
    hit.textContent = text.slice(start, start + query.length);
    link.append((start > 36 ? "..." : "") + text.slice(Math.max(0, start - 36), start),
                hit, text.slice(start + query.length, start + query.length + 62));
    if (!contents && !appendix) link.onclick = event => {
      event.preventDefault();
      if (narrow.matches) setRail(false);
      block.scrollIntoView({block: "center"});
      if (CSS.highlights) {
        const range = new Range();
        range.selectNodeContents(block);
        CSS.highlights.set("found", new Highlight(range));
      }
    };
    results.append(link);
  }
  const count = results.childElementCount;
  $("#matches h2").textContent = count + (count === 1 ? " result" : " results");
}
search.oninput = find;
search.onkeydown = event => {
  if (event.key === "Enter") results.querySelector("a")?.click();
};
document.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  const open = settings.find(button => button.ariaExpanded === "true");
  if (open) {
    expand(open, false);
    open.focus();
  } else if (search.value) {
    search.value = "";
    find();
  } else if (narrow.matches && !rail.hidden) {
    setRail(false);
    toggle.focus();
  }
});

const viewer = $("#diagram-view");
for (const button of $$(".diagram > button")) {
  button.onclick = () => {
    const image = button.querySelector("img, svg").cloneNode(true);
    const width = Number(image.getAttribute("width"));
    image.setAttribute("width", Math.max(720, Math.round(width * 1.35)));
    viewer.querySelector(":scope > :is(img, svg)")?.remove();
    viewer.append(image);
    viewer.showModal();
    viewer.scrollTo(0, 0);
  };
}
viewer.onclick = event => {
  if (event.target === viewer || event.target.closest("button")) viewer.close();
};

let notice;
for (const button of $$("button[data-action]")) {
  button.onclick = async () => {
    const figure = button.closest("figure");
    const copyLink = button.dataset.action === "link";
    const lines = Array.from(figure.querySelectorAll(".line"));
    const code = lines.length ? lines.map(line => line.textContent).join("\n") : figure.querySelector("code").textContent;
    const value = copyLink ? new URL("#" + figure.id, location.href).href : code;
    try {
      await navigator.clipboard.writeText(value);
      $("#status").textContent = copyLink ? "Link copied" : "Code copied";
    } catch {
      $("#status").textContent = "Clipboard access denied";
    }
    clearTimeout(notice);
    notice = setTimeout(() => $("#status").textContent = "", 1900);
  };
}
