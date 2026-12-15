(() => {
  if (window.__e2e) return;

  const norm = (s) => (s ?? "").replace(/\s+/g, " ").trim();
  const matcher = (m) => {
    if (m.re !== undefined) {
      const re = new RegExp(m.re, m.flags);
      return (s) => re.test(s);
    }
    if (m.exact) return (s) => norm(s) === norm(m.text);
    const needle = norm(m.text).toLowerCase();
    return (s) => norm(s).toLowerCase().includes(needle);
  };

  const hiddenByCss = (el) => !el.checkVisibility({ visibilityProperty: true });
  const ariaHidden = (el) => !!el.closest('[aria-hidden="true"]');
  const isVisible = (el) => {
    if (hiddenByCss(el)) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const HEADING = /^h([1-6])$/;
  const implicitRole = (el) => {
    const tag = el.localName;
    if (HEADING.test(tag)) return "heading";
    switch (tag) {
      case "a":
      case "area":
        return el.hasAttribute("href") ? "link" : null;
      case "button":
        return "button";
      case "textarea":
        return "textbox";
      case "select":
        return el.multiple || el.size > 1 ? "listbox" : "combobox";
      case "option":
        return "option";
      case "img":
        return el.getAttribute("alt") === "" ? "presentation" : "img";
      case "nav":
        return "navigation";
      case "main":
        return "main";
      case "aside":
        return "complementary";
      case "header":
        return el.closest("article,aside,main,nav,section") ? null : "banner";
      case "footer":
        return el.closest("article,aside,main,nav,section") ? null : "contentinfo";
      case "section":
        return el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby")
          ? "region"
          : null;
      case "form":
        return el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby") ? "form" : null;
      case "table":
        return "table";
      case "thead":
      case "tbody":
      case "tfoot":
        return "rowgroup";
      case "tr":
        return "row";
      case "th":
        return el.getAttribute("scope") === "row" ? "rowheader" : "columnheader";
      case "td":
        return el.closest("table")?.getAttribute("role") === "grid" ? "gridcell" : "cell";
      case "ul":
      case "ol":
        return "list";
      case "li":
        return "listitem";
      case "dialog":
        return "dialog";
      case "hr":
        return "separator";
      case "progress":
        return "progressbar";
      case "output":
        return "status";
      case "fieldset":
        return "group";
      case "details":
        return "group";
      case "article":
        return "article";
      case "input": {
        const type = (el.getAttribute("type") || "text").toLowerCase();
        if (["button", "submit", "reset", "image"].includes(type)) return "button";
        if (type === "checkbox") return "checkbox";
        if (type === "radio") return "radio";
        if (type === "range") return "slider";
        if (type === "number") return "spinbutton";
        if (type === "search") return el.hasAttribute("list") ? "combobox" : "searchbox";
        if (
          ["hidden", "file", "color", "date", "datetime-local", "month", "time", "week"].includes(
            type,
          )
        )
          return null;
        return el.hasAttribute("list") ? "combobox" : "textbox";
      }
      default:
        return null;
    }
  };
  const roleOf = (el) => {
    const explicit = (el.getAttribute("role") || "").trim().split(/\s+/)[0];
    return explicit || implicitRole(el);
  };

  const FROM_CONTENT = new Set([
    "button",
    "link",
    "heading",
    "tab",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "cell",
    "columnheader",
    "rowheader",
    "gridcell",
    "checkbox",
    "radio",
    "switch",
    "treeitem",
    "tooltip",
    "row",
  ]);

  const byIds = (ids) =>
    ids
      .split(/\s+/)
      .map((id) => document.getElementById(id))
      .filter(Boolean);

  const textOf = (node, skip, inLabel) => {
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue;
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node;
    if (el.localName === "script" || el.localName === "style") return "";
    if (el !== skip && (hiddenByCss(el) || el.getAttribute("aria-hidden") === "true")) return "";
    if (el !== skip && !inLabel) {
      const label = el.getAttribute("aria-label");
      if (label?.trim()) return label;
    }
    if (el.localName === "img") return el.getAttribute("alt") || "";
    if (el.localName === "svg") {
      const title = el.querySelector(":scope > title");
      return title ? title.textContent : "";
    }
    if (el.localName === "input" || el.localName === "textarea")
      return inLabel ? el.value || "" : "";
    if (el.localName === "select") return "";
    let out = "";
    for (const child of el.childNodes) out += textOf(child, skip, inLabel);
    const display = getComputedStyle(el).display;
    return display.startsWith("inline") && display !== "inline-block" && display !== "inline-flex"
      ? out
      : ` ${out} `;
  };

  const labelsOf = (el) => (el.labels ? [...el.labels] : []);

  const accessibleName = (el) => {
    const labelled = el.getAttribute("aria-labelledby");
    if (labelled) {
      const parts = byIds(labelled).map((n) => textOf(n, n, true));
      const joined = norm(parts.join(" "));
      if (joined) return joined;
    }
    const aria = el.getAttribute("aria-label");
    if (aria?.trim()) return norm(aria);
    const tag = el.localName;
    if (tag === "input") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if (type === "button" || type === "submit" || type === "reset") {
        const value = el.value || (type === "submit" ? "Submit" : type === "reset" ? "Reset" : "");
        if (value) return norm(value);
      }
      if (type === "image") return norm(el.getAttribute("alt") || el.getAttribute("title") || "");
    }
    if (
      tag === "input" ||
      tag === "textarea" ||
      tag === "select" ||
      tag === "button" ||
      tag === "meter" ||
      tag === "output" ||
      tag === "progress"
    ) {
      const labelText = norm(
        labelsOf(el)
          .map((l) => textOf(l, l, true))
          .join(" "),
      );
      if (labelText) return labelText;
    }
    if (tag === "img") {
      const alt = el.getAttribute("alt");
      if (alt) return norm(alt);
    }
    if (tag === "fieldset") {
      const legend = el.querySelector(":scope > legend");
      if (legend) return norm(textOf(legend, legend, true));
    }
    if (tag === "table") {
      const caption = el.querySelector(":scope > caption");
      if (caption) return norm(textOf(caption, caption, true));
    }
    if (tag === "svg") {
      const title = el.querySelector(":scope > title");
      if (title) return norm(title.textContent);
    }
    const role = roleOf(el);
    if (FROM_CONTENT.has(role) || tag === "a" || tag === "button") {
      const content = norm(textOf(el, el, false));
      if (content) return content;
    }
    const title = el.getAttribute("title");
    if (title?.trim()) return norm(title);
    if (tag === "input" || tag === "textarea") return norm(el.getAttribute("placeholder") || "");
    return "";
  };

  const truthy = (el, attr) => el.getAttribute(attr) === "true";
  const roleState = (el) => {
    const tag = el.localName;
    const native =
      (el instanceof HTMLInputElement && ["checkbox", "radio"].includes(el.type)) || false;
    const checkedAttr = el.getAttribute("aria-checked");
    return {
      checked: native ? el.checked : checkedAttr === "mixed" ? "mixed" : checkedAttr === "true",
      selected: truthy(el, "aria-selected") || (tag === "option" && el.selected),
      pressed: el.getAttribute("aria-pressed") === "mixed" ? "mixed" : truthy(el, "aria-pressed"),
      expanded: truthy(el, "aria-expanded"),
      disabled: isDisabled(el),
      level: HEADING.test(tag) ? Number(tag[1]) : Number(el.getAttribute("aria-level") || 0),
    };
  };

  const isDisabled = (el) => {
    if (el.matches?.(":disabled")) return true;
    if (el.closest("fieldset:disabled")) return true;
    for (let n = el; n; n = n.parentElement)
      if (n.getAttribute("aria-disabled") === "true") return true;
    return false;
  };

  const ownText = (el) => {
    if (el instanceof HTMLInputElement && ["button", "submit", "reset"].includes(el.type))
      return el.value;
    return textContentOf(el);
  };
  const textContentOf = (el) => {
    let out = "";
    const walk = (n) => {
      if (n.nodeType === Node.TEXT_NODE) out += n.nodeValue;
      else if (
        n.nodeType === Node.ELEMENT_NODE &&
        n.localName !== "script" &&
        n.localName !== "style"
      ) {
        for (const c of n.childNodes) walk(c);
      }
    };
    walk(el);
    return out;
  };

  const sortUnique = (els) => {
    const set = [...new Set(els)];
    return set.sort((a, b) =>
      a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    );
  };

  const descendants = (root) =>
    root === document ? [...document.querySelectorAll("*")] : [...root.querySelectorAll("*")];

  const step = (roots, s) => {
    switch (s.k) {
      case "css": {
        if (s.s.startsWith("xpath=")) {
          const out = [];
          for (const r of roots) {
            const snap = document.evaluate(
              s.s.slice(6),
              r,
              null,
              XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
              null,
            );
            for (let i = 0; i < snap.snapshotLength; i++) out.push(snap.snapshotItem(i));
          }
          return sortUnique(out);
        }
        if (s.s === "..") return sortUnique(roots.map((r) => r.parentElement).filter(Boolean));
        const out = [];
        for (const r of roots) out.push(...r.querySelectorAll(s.s));
        return sortUnique(out);
      }
      case "role": {
        const nameOk = s.name ? matcher(s.name) : null;
        const out = [];
        for (const r of roots)
          for (const el of descendants(r)) {
            if (roleOf(el) !== s.role) continue;
            if (!s.hidden && (hiddenByCss(el) || ariaHidden(el))) continue;
            const st = roleState(el);
            if (s.selected !== undefined && st.selected !== s.selected) continue;
            if (s.checked !== undefined && st.checked !== s.checked) continue;
            if (s.pressed !== undefined && st.pressed !== s.pressed) continue;
            if (s.expanded !== undefined && st.expanded !== s.expanded) continue;
            if (s.disabled !== undefined && st.disabled !== s.disabled) continue;
            if (s.level !== undefined && st.level !== s.level) continue;
            if (nameOk && !nameOk(accessibleName(el))) continue;
            out.push(el);
          }
        return sortUnique(out);
      }
      case "text": {
        const ok = matcher(s.m);
        const out = [];
        for (const r of roots) {
          const all = descendants(r);
          const hits = all.filter(
            (el) => el.localName !== "script" && el.localName !== "style" && ok(ownText(el)),
          );
          const set = new Set(hits);
          for (const el of hits) if (![...el.children].some((c) => set.has(c))) out.push(el);
        }
        return sortUnique(out);
      }
      case "label": {
        const ok = matcher(s.m);
        const out = [];
        for (const r of roots)
          for (const el of descendants(r)) {
            if (
              !["input", "textarea", "select", "button", "meter", "output", "progress"].includes(
                el.localName,
              ) &&
              !el.hasAttribute("aria-label") &&
              !el.hasAttribute("aria-labelledby")
            )
              continue;
            const labelled = el.getAttribute("aria-labelledby");
            const texts = [];
            if (labelled) texts.push(...byIds(labelled).map((n) => norm(textOf(n, n, true))));
            if (el.getAttribute("aria-label")) texts.push(norm(el.getAttribute("aria-label")));
            texts.push(...labelsOf(el).map((l) => norm(textOf(l, l, true))));
            if (texts.some((t) => t && ok(t))) out.push(el);
          }
        return sortUnique(out);
      }
      case "attr": {
        const ok = matcher(s.m);
        const out = [];
        for (const r of roots)
          for (const el of descendants(r))
            if (el.hasAttribute(s.name) && ok(el.getAttribute(s.name))) out.push(el);
        return sortUnique(out);
      }
      case "filter":
        return roots.filter((el) => {
          if (s.hasText && !matcher(s.hasText)(textContentOf(el))) return false;
          if (s.hasNotText && matcher(s.hasNotText)(textContentOf(el))) return false;
          if (s.has && resolve(s.has, [el]).length === 0) return false;
          if (s.hasNot && resolve(s.hasNot, [el]).length > 0) return false;
          return true;
        });
      case "nth":
        return roots[s.i < 0 ? roots.length + s.i : s.i]
          ? [roots[s.i < 0 ? roots.length + s.i : s.i]]
          : [];
      case "union":
        return sortUnique(s.chains.flatMap((c) => resolve(c, [document])));
      default:
        throw new Error(`unknown locator step ${s.k}`);
    }
  };

  const resolve = (chain, roots) => {
    let cur = roots;
    for (const s of chain) cur = step(cur, s);
    return cur;
  };

  let seq = 0;
  const strict = (chain, els) => {
    if (els.length > 1) {
      throw new Error(
        `strict mode violation: locator ${JSON.stringify(chain).slice(0, 200)} resolved to ${els.length} elements`,
      );
    }
    return els[0];
  };

  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  };

  let lastMutation = performance.now();
  new MutationObserver(() => {
    lastMutation = performance.now();
  }).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
    attributeFilter: undefined,
  });
  const SETTLE_MS = 150;

  window.__e2e = {
    settled: () => performance.now() - lastMutation >= SETTLE_MS,
    count: (chain) => resolve(chain, [document]).length,
    state: (chain) => {
      const els = resolve(chain, [document]);
      const el = els.length === 1 ? els[0] : undefined;
      return {
        count: els.length,
        visible: els.map(isVisible),
        enabled: els.map((e) => !isDisabled(e)),
        editable: els.map((e) => !isDisabled(e) && !e.readOnly),
        checked: els.map((e) => !!(e.checked ?? roleState(e).checked)),
        text: els.map((e) => textContentOf(e)),
        inner: els.map((e) => e.textContent ?? ""),
        value: els.map((e) => ("value" in e ? e.value : "")),
        focused: els.map((e) => e === document.activeElement),
        single: !!el,
      };
    },
    attr: (chain, name) => {
      const el = strict(chain, resolve(chain, [document]));
      return el ? el.getAttribute(name) : undefined;
    },
    inViewport: (chain, ratio) => {
      const el = strict(chain, resolve(chain, [document]));
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
      const h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
      const area = r.width * r.height;
      if (area === 0 || w <= 0 || h <= 0) return false;
      return (w * h) / area >= (ratio ?? 1e-9) - 1e-6;
    },
    box: (chain) => {
      const el = strict(chain, resolve(chain, [document]));
      return el && isVisible(el) ? rectOf(el) : null;
    },
    tag: (chain, which) => {
      const els = resolve(chain, [document]);
      const el = which === undefined ? strict(chain, els) : els[which];
      if (!el) return null;
      const id = `e2e-${Date.now()}-${++seq}`;
      el.setAttribute("data-e2e-target", id);
      return id;
    },
    untag: (id) =>
      document.querySelector(`[data-e2e-target="${id}"]`)?.removeAttribute("data-e2e-target"),
    one: (chain) => {
      const el = strict(chain, resolve(chain, [document]));
      if (!el) throw new Error("locator resolved to no element");
      return el;
    },
    all: (chain) => resolve(chain, [document]),
    actionable: (chain) => {
      const els = resolve(chain, [document]);
      const el = strict(chain, els);
      if (!el) return { ok: false, why: "no element" };
      if (!isVisible(el)) return { ok: false, why: "not visible" };
      if (isDisabled(el)) return { ok: false, why: "disabled" };
      el.scrollIntoView({ block: "center", inline: "center" });
      const r = el.getBoundingClientRect();
      const x = r.x + r.width / 2;
      const y = r.y + r.height / 2;
      const top = document.elementFromPoint(x, y);
      if (!top || (top !== el && !el.contains(top) && !top.contains(el)))
        return {
          ok: false,
          why: `obscured by ${top ? `${top.localName}.${top.className}` : "nothing"}`,
        };
      return { ok: true, rect: rectOf(el) };
    },
  };
})();
