const select = id => document.getElementById(id);
const names = new Map(Object.entries({
  abudhabi: "Abu Dhabi", cota: "COTA", redbull: "Red Bull Ring", vegas: "Las Vegas",
  jacarepagua: "Jacarepaguá", nurburgring: "Nürburgring", magny_cours: "Magny-Cours",
  mont_tremblant: "Mont-Tremblant", mexico: "Mexico City", montreal: "Montréal", portimao: "Portimão",
}));
export function title(value) {
  return names.get(value) ?? value.replaceAll("_", " ").replace(/\b\w/g, c => c.toUpperCase());
}
const times = ["dawn", "day", "dusk", "night"];
const weather = ["dry", "wet", "rain", "storm", "overcast", "fog"];
const turns = ["T1", "T5"];
const stage = run => "Pass " + run.number;

export function changedTurns(pair, key, onlyChanged) {
  if (!onlyChanged) return turns;
  if (pair.length < 2) return [];
  return turns.filter(turn => pair[0].views[turn].cells[key].sha256 !== pair[1].views[turn].cells[key].sha256);
}

// Match the wx-grid road sample on the original PNG, independent of display size.
export function roadMedian(rgba, width, height, track, turn) {
  // At this fixed camera the centre of Hockenheim T5 is the traffic island.
  const centre = track === "hockenheim" && turn === "T5" ? 0.275 : 0.5;
  const road = [];
  for (let y = Math.floor(height * 0.77); y < Math.ceil(height * 0.93); y++) {
    for (let x = 0; x < width; x++) {
      if (Math.abs((x + 0.5) / width - centre) > 0.065) continue;
      const i = 4 * (y * width + x);
      road.push(0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]);
    }
  }
  return Math.round(road.sort((a, b) => a - b)[Math.floor(road.length / 2)]);
}

const comparisons = [["wet", "rain"], ["rain", "storm"], ["overcast", "fog"], ["dry", "wet"]];

export function weatherDistance(a, b) {
  if (!a.length || a.length !== b.length || a.length % 4) throw Error("Expected matching RGBA thumbnails");
  let total = 0;
  for (let i = 0; i < a.length; i += 4) {
    for (let c = i; c < i + 3; c++) total += Math.abs(a[c] - b[c]);
  }
  return total / (a.length / 4 * 3);
}

function frame(run, turn, key, onThumbnail) {
  const cell = run.views[turn].cells[key];
  const figure = document.createElement("figure");
  const link = document.createElement("a");
  const img = document.createElement("img");
  img.loading = "lazy";
  img.width = run.viewport.width;
  img.height = run.viewport.height;
  img.alt = [title(run.track), turn, ...key.split("-").map(title), stage(run)].join(" ");

  link.append(img);
  const caption = document.createElement("figcaption");
  caption.textContent = turn + " · " + (onThumbnail ? title(key.split("-")[1]) + " · " : "") + stage(run) + " · L " + cell.meanL.toFixed(1);
  img.addEventListener("load", () => {
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(img, 0, 0);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const value = roadMedian(pixels.data, canvas.width, canvas.height, run.track, turn);
    const badge = document.createElement("strong");
    badge.textContent = "Road " + value + (value < 28 ? " · dim" : "");
    if (value < 28) badge.className = "dim";
    caption.append(" · ", badge);
    if (onThumbnail) {
      canvas.width = 80;
      canvas.height = 45;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, 80, 45);
      onThumbnail(ctx.getImageData(0, 0, 80, 45).data);
    }
  }, { once: true });
  link.href = img.src = "images/" + cell.sha256 + ".png";
  figure.append(link, caption);
  return figure;
}

function compareWeather(run, t, turn, conditions) {
  const section = document.createElement("section");
  const summary = document.createElement("strong");
  summary.style.gridColumn = "1 / -1";
  const thumbs = [];
  for (const w of conditions) {
    const figure = frame(run, turn, t + "-" + w, data => {
      thumbs.push(data);
      if (thumbs.length !== 2) return;
      const distance = weatherDistance(...thumbs);
      summary.textContent = turn + " · RGB difference " + distance.toFixed(2) + (distance < 8 ? " · check similarity" : "");
      if (distance < 8) summary.className = "dim";
    });
    section.append(figure);
  }
  section.append(summary);
  return section;
}

function start(runs) {
  const main = document.querySelector("main");
  const status = select("status"), changed = select("changed");
  const query = new URLSearchParams(location.search);
  const track = select("track"), before = select("before"), after = select("after");
  const time = select("time"), wx = select("weather");
  const tracks = [...new Set(runs.map(run => run.track))].sort((a,b) => title(a).localeCompare(title(b)));
  for (const id of tracks) track.add(new Option(title(id), id));
  for (const t of times) time.add(new Option(title(t), t));
  for (const w of weather) wx.add(new Option(title(w), w));

  for (const pair of comparisons) wx.add(new Option(pair.map(title).join(" vs "), pair.join("-")));

  function render() {
    const comparison = comparisons.find(pair => pair.join("-") === wx.value);
    before.disabled = !!comparison;
    const pair = [...new Set([before.value, after.value])].map(id => runs.find(run => run.id === id));
    if (comparison) pair.splice(0, pair.length - 1);
    main.replaceChildren();
    const params = new URLSearchParams();
    for (const field of [track, before, after, time, wx]) if (field.value) params.set(field.id, field.value);
    changed.disabled = pair.length < 2;
    if (changed.checked && !changed.disabled) params.set("changed", "1");
    select("share").href = "?" + params;
    if (location.protocol !== "file:") window.history.replaceState(null, "", "?" + params);
    let count = 0;
    const details = pair.map(run => stage(run) + " · " + run.views.T1.capturedAt.slice(0, 10)
      + " · " + run.backend + " · seed " + run.seed).join("  /  ") +
      ". L is the frame average. Road is median brightness (0–255) near the bottom centre, shifted left for Hockenheim T5. Below 28 merits a closer look. Wet means damp pavement without falling rain.";
    if (comparison) {
      for (const t of times) {
        if (time.value && time.value !== t) continue;
        const heading = document.createElement("h2");
        heading.textContent = t + " · " + comparison.join(" vs ");
        main.append(heading);
        for (const turn of turns) main.append(compareWeather(pair[0], t, turn, comparison));
      }
      status.textContent = details + " Each turn compares the selected pass at 80 × 45. Mean RGB differences below 8 suggest similar lighting. Browser resizing can affect the score.";
      return;
    }
    for (const t of times) for (const w of weather) {
      if ((time.value && time.value !== t) || (wx.value && wx.value !== w)) continue;
      const visible = changedTurns(pair, t + "-" + w, changed.checked && !changed.disabled);
      if (!visible.length) continue;
      count += visible.length;
      const heading = document.createElement("h2");
      heading.textContent = t + " · " + w;
      const section = document.createElement("section");
      for (const turn of visible) for (const run of pair) section.append(frame(run, turn, t + "-" + w));
      main.append(heading, section);
    }
    status.textContent = count ? count + (count === 1 ? " view · " : " views · ") + details : "No changed shots match these filters.";
  }

  function populate(restore = false) {
    const sets = runs.filter(run => run.track === track.value);
    sets.forEach((run, index) => { run.number = index + 1; });
    for (const menu of [before, after]) {
      menu.replaceChildren();
      for (const run of sets) menu.add(new Option(stage(run), run.id));
    }
    after.selectedIndex = sets.length - 1;
    if (restore) {
      for (const field of [before, after, time, wx]) {
        if ([...field.options].some(option => option.value === query.get(field.id))) field.value = query.get(field.id);
      }
      changed.checked = query.get("changed") === "1";
    }
    render();
  }

  track.value = runs.find(run => run.track === "monaco")?.track ?? runs[0].track;
  if (runs.some(run => run.track === query.get("track"))) track.value = query.get("track");
  track.onchange = () => populate();
  for (const menu of [before, after, time, wx, changed]) menu.onchange = render;
  populate(true);
}

// The changes page imports the shared labels without mounting the archive.
if (typeof document !== "undefined" && select("before")) fetch("index.json", {cache:"no-cache"}).then(response => response.json()).then(start).catch(() => {
  select("status").textContent = "Could not load the lighting archive. Reload this page over HTTP.";
});
