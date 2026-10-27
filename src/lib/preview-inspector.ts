/**
 * The script that lets the preview be edited by pointing at it.
 *
 * Written into every website workspace as `instrumentation-client.ts`, which
 * Next.js (15.3+) runs in the browser before the app starts. Nothing the
 * agents write is touched, and it is never exported (project-archive.ts
 * NEVER_EXPORT). It does nothing unless the page is inside a frame - Pixe's
 * preview - and it only takes orders from that parent window.
 *
 * Three things, all reported to the parent with postMessage:
 *   select - hover outlines an element, a click reports what it is, for
 *            "change this" follow-ups that name the element and its file;
 *   text   - a click on a piece of text makes it editable in place, and
 *            Enter or leaving it reports the before and after;
 *   drop   - an image file dropped on a picture (or a background image)
 *            reports the file and what it replaces. Always on in the frame.
 *
 * Kept as plain JavaScript with type-checking off: it is compiled by the
 * generated app's own tsc, under whatever settings that app has.
 */
export const INSPECTOR_FILENAME = "instrumentation-client.ts";

export const INSPECTOR_SOURCE = `// @ts-nocheck
// Written by Pixe for its preview editor. Inactive outside the preview frame,
// and left out of every download.
(function () {
  if (typeof window === "undefined" || window.parent === window || window.__pixeInspector) return;
  window.__pixeInspector = true;

  var mode = "off";
  var hovered = null;
  var editing = null;
  var box = document.createElement("div");
  var label = document.createElement("div");

  function style(el, css) { for (var k in css) el.style[k] = css[k]; }
  style(box, { position: "fixed", pointerEvents: "none", zIndex: "2147483646", border: "2px solid #F49D70",
    background: "rgba(244,157,112,0.10)", borderRadius: "4px", display: "none", transition: "all 60ms ease-out" });
  style(label, { position: "fixed", pointerEvents: "none", zIndex: "2147483647", background: "#F49D70", color: "#111",
    font: "600 11px/1.6 ui-sans-serif, system-ui, sans-serif", padding: "0 6px", borderRadius: "3px", display: "none" });

  function mount() {
    if (!box.isConnected && document.body) { document.body.appendChild(box); document.body.appendChild(label); }
  }

  function post(message) {
    message.source = "pixe-inspector";
    message.route = location.pathname;
    window.parent.postMessage(message, "*");
  }

  function isLeafText(el) {
    if (!el || !el.childNodes || !el.childNodes.length) return false;
    for (var i = 0; i < el.childNodes.length; i++) {
      var n = el.childNodes[i];
      if (n.nodeType !== 3 && !(n.nodeType === 1 && /^(BR|WBR)$/.test(n.tagName))) return false;
    }
    return (el.textContent || "").trim().length > 0;
  }

  function imageSource(el) {
    if (!el) return null;
    if (el.tagName === "IMG") return el.currentSrc || el.src;
    var bg = getComputedStyle(el).backgroundImage;
    var m = bg && /url\\(["']?([^"')]+)["']?\\)/.exec(bg);
    return m ? m[1] : null;
  }

  function imageUnder(el) {
    for (var cur = el, depth = 0; cur && depth < 4; cur = cur.parentElement, depth++) {
      if (imageSource(cur)) return cur;
    }
    // A picture inside the element, as with next/image's wrapper spans.
    return el && el.querySelector ? el.querySelector("img") : null;
  }

  function target(el) {
    if (!el || el === document.body || el === document.documentElement) return null;
    if (mode === "text") return isLeafText(el) ? el : null;
    return el;
  }

  function outline(el, text) {
    mount();
    if (!el) { box.style.display = "none"; label.style.display = "none"; return; }
    var r = el.getBoundingClientRect();
    style(box, { display: "block", top: r.top + "px", left: r.left + "px", width: r.width + "px", height: r.height + "px" });
    label.textContent = text || el.tagName.toLowerCase();
    style(label, { display: "block", top: Math.max(0, r.top - 18) + "px", left: r.left + "px" });
  }

  function describe(el) {
    var cls = typeof el.className === "string" ? el.className : (el.getAttribute("class") || "");
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || null,
      className: cls.slice(0, 600) || null,
      text: (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 300) || null,
      src: imageSource(el),
      html: el.outerHTML.slice(0, 1200),
    };
  }

  // The page regions around an element, nearest first: a header link and a
  // footer link can share their words and classes, but not where they sit.
  function landmarks(el) {
    var out = [];
    for (var cur = el.parentElement; cur; cur = cur.parentElement) {
      var t = cur.tagName.toLowerCase();
      if (/^(header|footer|nav|aside|main)$/.test(t) && out.indexOf(t) === -1) out.push(t);
    }
    return out;
  }

  function finishEdit(commit) {
    var el = editing;
    if (!el) return;
    editing = null;
    el.removeAttribute("contenteditable");
    el.style.outline = "";
    var before = el.getAttribute("data-pixe-before") || "";
    el.removeAttribute("data-pixe-before");
    var after = (el.innerText || "").replace(/\\s+/g, " ").trim();
    if (!commit) { el.textContent = before; return; }
    var cls = typeof el.className === "string" ? el.className : (el.getAttribute("class") || "");
    if (after && after !== before.replace(/\\s+/g, " ").trim()) {
      post({ type: "text-edit", before: before, after: after, className: cls || null, landmarks: landmarks(el) });
    }
  }

  function startEdit(el) {
    finishEdit(true);
    editing = el;
    el.setAttribute("data-pixe-before", el.textContent || "");
    el.setAttribute("contenteditable", "plaintext-only");
    el.style.outline = "2px solid #F49D70";
    el.focus();
    var range = document.createRange();
    range.selectNodeContents(el);
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    outline(null);
  }

  document.addEventListener("mousemove", function (e) {
    if (mode === "off" || editing) return;
    hovered = target(e.target);
    outline(hovered, hovered ? (mode === "text" ? "edit text" : hovered.tagName.toLowerCase()) : "");
  }, true);

  document.addEventListener("click", function (e) {
    if (mode === "off") return;
    if (editing && editing.contains(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    var el = target(e.target);
    if (!el) { finishEdit(true); return; }
    if (mode === "text") startEdit(el);
    else post({ type: "selected", element: describe(el) });
  }, true);

  // Links and buttons must not act while pointing at things.
  ["mousedown", "mouseup", "submit", "pointerdown"].forEach(function (name) {
    document.addEventListener(name, function (e) {
      if (mode !== "off" && !(editing && editing.contains(e.target))) { e.preventDefault(); e.stopPropagation(); }
    }, true);
  });

  document.addEventListener("keydown", function (e) {
    if (editing) {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finishEdit(true); }
      else if (e.key === "Escape") { e.preventDefault(); finishEdit(false); }
      return;
    }
    if (e.key === "Escape" && mode !== "off") { mode = "off"; outline(null); post({ type: "mode", mode: "off" }); }
  }, true);

  document.addEventListener("focusout", function (e) {
    if (editing && e.target === editing) finishEdit(true);
  }, true);

  document.addEventListener("dragover", function (e) {
    var types = e.dataTransfer && e.dataTransfer.types;
    if (!types || Array.prototype.indexOf.call(types, "Files") === -1) return;
    var img = imageUnder(e.target);
    if (!img) { outline(null); return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    outline(img, "drop to replace");
  }, true);

  document.addEventListener("dragleave", function () { outline(null); }, true);

  document.addEventListener("drop", function (e) {
    var img = imageUnder(e.target);
    var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!img || !file) return;
    e.preventDefault();
    e.stopPropagation();
    outline(null);
    if (!/^image\\//.test(file.type)) { post({ type: "error", message: "Only an image can replace a picture." }); return; }
    post({ type: "image-drop", src: imageSource(img), file: file });
  }, true);

  window.addEventListener("message", function (e) {
    if (e.source !== window.parent || !e.data || e.data.source !== "pixe") return;
    // Pixe asks when the frame loads, in case it was not listening when this announced itself.
    if (e.data.type === "hello") { post({ type: "ready" }); return; }
    if (e.data.type === "mode") {
      finishEdit(true);
      mode = e.data.mode === "select" || e.data.mode === "text" ? e.data.mode : "off";
      if (mode === "off") outline(null);
    }
  });

  post({ type: "ready" });
})();
export {};
`;
