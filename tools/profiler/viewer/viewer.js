"use strict";
const $ = (id) => document.getElementById(id),
  video = document.querySelector("video"),
  dialog = document.querySelector("dialog");
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)),
  ms = (n) => n.toFixed(1) + " ms",
  sec = (n) => (n / 1000).toFixed(3) + " s";
function idx(a, x, key = 0) {
  let i = 0,
    j = a.length;
  while (i < j) {
    let mid = (i + j) >>> 1;
    if ((key == null ? a[mid] : a[mid][key]) <= x) i = mid + 1;
    else j = mid;
  }
  return i - 1;
}

const sessions = window.sessions;
function choose(el, options, preferred) {
  el.replaceChildren(
    ...options.map(([value, label]) => new Option(label, value)),
  );
  if (options.some(([v]) => v === preferred)) el.value = preferred;
}
choose(
  $("runs"),
  Object.entries(sessions).map(([k, v]) => [k, v.name]),
  location.hash.slice(1),
);
const tag = $("runs").value,
  session = sessions[tag],
  script = document.createElement("script");
script.src = tag + ".js";
script.onerror = () => {
  $("feedback").textContent = "无法载入 " + tag + ".js";
};
script.onload = () => init(window.P);
document.body.append(script);
$("runs").onchange = () => {
  location.hash = $("runs").value;
  location.reload();
};
function init(d) {
  const D = d.end,
    rows = Object.entries(d.tracks).filter(([, a]) => a.length),
    L = 146,
    H = 19,
    B = 22;
  const keys = rows.map(([k]) => k),
    C = $("lanes"),
    O = $("overview");
  const isNative = (n) => /^(CPU|切出|C\+\+)/.test(n);
  const languages = keys.filter((k) => /Python|JS/.test(k)),
    native = keys.filter(isNative);
  choose(
    $("lang"),
    languages.map((n) => [n, n]),
    languages.includes("Python · 扫描")
      ? "Python · 扫描"
      : languages.reduce(
          (best, k) =>
            !best || d.tracks[k].length > d.tracks[best].length ? k : best,
          null,
        ),
  );
  choose(
    $("nativeTrack"),
    native.map((n) => [n, n]),
    "C++ · Maa",
  );
  choose(
    $("source"),
    Object.keys(d.videos).map((k) => [
      k,
      { d: "桌面", c: "客户端", g: "游戏" }[k] || k,
    ]),
    "d",
  );
  let t = 0,
    left = 0,
    span = D,
    w = 1,
    drag,
    raf,
    raw = false,
    last = 0,
    rate = 1,
    queued = false;
  const scale = (x) => L + ((x - left) / span) * (w - L - 8);
  const from = (x) => left + span * clamp((x - L) / (w - L - 8), 0, 1);
  const frames = () => d.videos[$("source").value];
  const color = (n) =>
    n.includes("超时")
      ? "#f27b70"
      : n.startsWith("切出")
        ? "#c29bee"
        : isNative(n)
          ? "#71e1c0"
          : languages.includes(n)
            ? "#75caff"
            : n.endsWith("帧")
              ? "#708aa2"
              : "#efba6e";
  const stack = (r) => d.stacks[r[2]].map((i) => d.frames[i]);
  const prefix = new WeakMap();
  function ends(a) {
    if (!prefix.has(a)) {
      let end = 0;
      prefix.set(
        a,
        a.map((r) => (end = Math.max(r[1], end))),
      );
    }
    return prefix.get(a);
  }
  function latest(a, x) {
    if (!a?.length) return;
    let i = idx(a, x),
      j = i + 1,
      found = a[i];
    if (found?.[1] >= x) return found;
    if (a[j] && (!found || a[j][0] - x < x - found[0])) found = a[j];
    const max = ends(a);
    for (; i >= 0 && max[i] >= x; i--) if (a[i][1] >= x) return a[i];
    if (found && Math.abs(found[0] - x) <= 12) return found;
  }
  function stackTrack(name, selector, caption) {
    const track = $(name),
      thread = $(selector);
    let events = [];
    function filter() {
      const all = d.tracks[track.value] || [];
      events = thread.value
        ? all.filter((r) => String(r[3]) === thread.value)
        : all;
    }
    function select() {
      const all = d.tracks[track.value] || [];
      const ids = new Set(all.map((r) => r[3]).filter(Boolean));
      choose(thread, [
        ["", caption],
        ...Array.from(ids, (id) => [String(id), "T" + id]),
      ]);
      thread.hidden = ids.size <= 1;
      filter();
    }
    select();
    track.onchange = () => {
      select();
      stacks();
    };
    thread.onchange = () => {
      filter();
      stacks();
    };
    return { at: (x) => latest(events, x), select };
  }
  const language = stackTrack("lang", "languageThread", "语言线程");
  const system = stackTrack("nativeTrack", "thread", "原生线程");
  const label = (r) => (r ? (r[3] ? "T" + r[3] + "  " : "") + sec(r[0]) : "");
  function display(which, timer, r) {
    const list = $(which);
    $(timer).textContent = label(r);
    if (list.dataset.key === String(r?.[2]) + raw) return;
    list.dataset.key = String(r?.[2]) + raw;
    let items = r ? stack(r) : ["此处无样本"];
    if (!raw) {
      const reduced = items.filter(
        (x) =>
          !/^(ntoskrnl|ntdll|kernelbase|win32k|ucrtbase|python3\d+)!/i.test(x),
      );
      if (reduced.length) items = reduced;
    }
    list.replaceChildren(
      ...items.map((s) => {
        const li = document.createElement("li");
        li.textContent = s;
        return li;
      }),
    );
  }
  function stacks() {
    display("python", "pytime", language.at(t));
    display("native", "ctime", system.at(t));
    const m =
      latest(d.tracks["条件等待"], t) ||
      latest(d.tracks["条件超时"], t) ||
      latest(d.tracks["输入与界面"], t);
    $("dish").textContent = m ? stack(m)[0].split(" → ")[0] : session.name;
    $("action").textContent = m ? ms(m[1] - m[0]) : "";
    $("feedback").textContent =
      "录像 " +
      sec(frames()[Math.max(0, idx(frames(), t, null))]) +
      "　/　" +
      session.summary;
  }
  function setup(c, height) {
    const r = devicePixelRatio;
    c.style.height = height + "px";
    c.width = Math.round(w * r);
    c.height = Math.round(height * r);
    const ctx = c.getContext("2d");
    ctx.scale(r, r);
    ctx.font = "12px system-ui";
    return ctx;
  }
  function draw() {
    queued = false;
    w = C.clientWidth;
    const h = B + H * rows.length,
      c = setup(C, h),
      o = setup(O, 30);
    const sx = (w - L - 8) / D;
    o.fillStyle = "#bfcbd9";
    o.fillText("全程", 14, 19);
    o.fillStyle = "#36475b";
    o.fillRect(L, 6, w - L - 8, 17);
    o.fillStyle = "#659b96";
    o.fillRect(L + left * sx, 6, Math.max(2, span * sx), 17);
    const unit = (92 * span) / (w - L - 8),
      base = 10 ** Math.floor(Math.log10(unit)),
      step = base * [1, 2, 5, 10].find((k) => k * base >= unit);
    for (let v = Math.ceil(left / step) * step; v <= left + span; v += step) {
      let x = scale(v);
      c.fillStyle = "#2c3642";
      c.fillRect(x, B, 1, h);
      c.fillStyle = "#a5baca";
      c.fillText(sec(v), x, 14);
    }
    rows.forEach(([name, a], i) => {
      let y = B + i * H;
      c.fillStyle = "#ffffff08";
      c.fillRect(L, y, w - L - 8, H - 2);
      c.fillStyle = "#cfdae5";
      c.fillText(name, 20, y + 13);
      c.fillStyle = color(name);
      c.fillRect(9, y + 3, 3, 11);
      let right = L - 1;
      for (let j = idx(ends(a), left - 0.001, null) + 1; j < a.length; j++) {
        const [s, e] = a[j];
        if (e < left) continue;
        if (s > left + span) break;
        const l = Math.max(L, Math.floor(scale(s))),
          r = Math.min(w - 8, Math.max(l + 1, Math.floor(scale(e))));
        if (r > right)
          c.fillRect(Math.max(l, right), y + 3, r - Math.max(l, right), H - 8);
        right = Math.max(right, r);
      }
    });
    cursor();
  }
  function schedule() {
    if (!queued) {
      queued = true;
      requestAnimationFrame(draw);
    }
  }
  function cursor() {
    const x = scale(t);
    $("cursor").style.transform =
      "translateX(" + (x < L || x > w ? -4 : x) + "px)";
    $("clock").textContent = sec(t) + " / " + sec(D);
    $("frameNo").textContent = "#" + Math.max(0, idx(frames(), t, null));
    $("viewtime").textContent = sec(left) + " – " + sec(left + span);
  }
  let playing = false,
    previous;
  function pause() {
    playing = false;
    cancelAnimationFrame(raf);
    video.pause();
    $("play").textContent = "▶ 播放";
    stacks();
  }
  function seek(v) {
    pause();
    t = clamp(v, 0, D);
    video.currentTime = t / 1000;
    if (t < left || t > left + span) {
      left = clamp(t - span * 0.2, 0, D - span);
      schedule();
    }
    cursor();
    stacks();
  }
  function tick(now) {
    if (!playing) return;
    // Static windows stop delivering WGC frames. Keep following the trace after EOF.
    t = Math.min(
      D,
      frames().length === 1 || video.ended || video.paused
        ? t + Math.max(0, now - previous) * rate
        : video.currentTime * 1000,
    );
    previous = now;
    if (t > left + span || t < left) {
      left = clamp(t - span * 0.12, 0, D - span);
      schedule();
    }
    cursor();
    if (now - last > 120) {
      stacks();
      last = now;
    }
    if (t >= D) pause();
    else raf = requestAnimationFrame(tick);
  }
  $("play").onclick = async () => {
    if (playing) {
      pause();
      return;
    }
    if (t >= D) seek(0);
    playing = true;
    try {
      if (frames().length > 1 && !(t >= video.duration * 1000))
        await video.play();
    } catch (err) {
      if (err.name === "AbortError") return;
      pause();
      $("feedback").textContent = "录像播放失败";
      return;
    }
    if (!playing) return;
    previous = performance.now();
    $("play").textContent = "Ⅱ 暂停";
    raf = requestAnimationFrame(tick);
  };
  function source() {
    pause();
    video.src = tag + $("source").value + ".mp4";
    video.playbackRate = rate;
    video.currentTime = t / 1000;
    cursor();
    stacks();
  }
  video.onerror = () => {
    $("feedback").textContent = "无法解码录像，请检查本地 MP4 文件";
  };
  $("source").onchange = source;
  $("rate").onclick = () => {
    rate = rate >= 4 ? 0.25 : rate * 2;
    video.playbackRate = rate;
    $("rate").textContent = rate + "×";
  };
  $("raw").onclick = () => {
    raw = !raw;
    $("raw").textContent = raw ? "折叠系统帧" : "展开系统帧";
    stacks();
  };
  function step(n) {
    const a = frames();
    const i = n < 0 ? idx(a, t - 0.001, null) : idx(a, t + 0.001, null) + 1;
    seek(i < 0 ? 0 : (a[i] ?? D));
  }
  $("prev").onclick = () => step(-1);
  $("next").onclick = () => step(1);
  function zoom(v, z = t) {
    let size = clamp(v, Math.min(24, D), D);
    left = clamp(z - ((z - left) * size) / span, 0, D - size);
    span = size;
    schedule();
  }
  $("plus").onclick = () => zoom(span / 2);
  $("minus").onclick = () => zoom(span * 2);
  $("reset").onclick = () => zoom(D);
  C.onwheel = (e) => {
    e.preventDefault();
    zoom(span * (e.deltaY > 0 ? 1.4 : 1 / 1.4), from(e.offsetX));
  };
  O.onclick = (e) => seek(((e.offsetX - L) / (w - L - 8)) * D);
  C.onpointerdown = (e) => {
    pause();
    drag = [e.offsetX, left];
    C.setPointerCapture(e.pointerId);
  };
  C.onpointermove = (e) => {
    let tip = $("tip");
    tip.hidden = true;
    if (drag) {
      left = clamp(
        drag[1] + ((drag[0] - e.offsetX) * span) / (w - L - 8),
        0,
        D - span,
      );
      schedule();
      return;
    }
    let row = rows[Math.floor((e.offsetY - B) / H)];
    if (!row || e.offsetX < L) return;
    const x = from(e.offsetX),
      r = latest(row[1], x);
    tip.textContent =
      sec(x) +
      "  " +
      row[0] +
      (r
        ? "\n" +
          label(r) +
          "  " +
          ms(r[1] - r[0]) +
          "\n" +
          stack(r).slice(0, 2).join("\n")
        : "");
    tip.style.left = Math.min(innerWidth - 440, e.clientX + 8) + "px";
    tip.style.top = Math.max(0, e.clientY - 100) + "px";
    tip.hidden = false;
  };
  C.onpointerleave = () => {
    $("tip").hidden = true;
  };
  C.onpointercancel = () => (drag = null);
  C.onpointerup = (e) => {
    if (drag && Math.abs(e.offsetX - drag[0]) < 4) {
      const name = rows[Math.floor((e.offsetY - B) / H)]?.[0];
      if (isNative(name)) {
        $("nativeTrack").value = name;
        system.select();
      }
      if (languages.includes(name)) {
        $("lang").value = name;
        language.select();
      }
      seek(e.offsetX < L ? t : from(e.offsetX));
    }
    drag = null;
  };
  onkeydown = (e) => {
    if (dialog.open || e.target.tagName === "SELECT") return;
    if (["Space", "ArrowLeft", "ArrowRight"].includes(e.code)) {
      e.preventDefault();
      if (e.code === "Space") $("play").click();
      else step(e.code === "ArrowLeft" ? -1 : 1);
    }
  };
  $("details").textContent = session.details;
  $("info").onclick = () => dialog.showModal();
  $("close").onclick = () => dialog.close();
  $("meta").textContent = session.name + "　" + sec(D);
  onresize = schedule;
  draw();
  source();
}
