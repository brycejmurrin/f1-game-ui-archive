const select = id => document.getElementById(id);
const main = document.querySelector("main");
const status = select("status");
const title = str => str[0].toUpperCase() + str.slice(1);
const times = ["dawn", "day", "dusk", "night"];
const weather = ["dry", "wet", "rain", "storm", "overcast", "fog"];
const stage = run => run.id.slice(run.track.length + 1).replace(/-?review$/, "").replaceAll("-", " ") || "initial";

function frame(run, turn, key) {
  const cell = run.views[turn].cells[key];
  const figure = document.createElement("figure");
  const link = document.createElement("a");
  const img = document.createElement("img");
  img.loading = "lazy";
  img.width = run.viewport.width;
  img.height = run.viewport.height;
  img.alt = [run.track, turn, key, stage(run)].join(" ");
  link.href = img.src = "images/" + cell.sha256 + ".png";
  link.append(img);
  const caption = document.createElement("figcaption");
  caption.textContent = turn + " · " + stage(run) + " · L " + cell.meanL.toFixed(1);
  figure.append(link, caption);
  return figure;
}

function start(runs) {
  const track = select("track"), before = select("before"), after = select("after");
  const time = select("time"), wx = select("weather");
  for (const id of new Set(runs.map(run => run.track))) track.add(new Option(title(id), id));
  for (const t of times) time.add(new Option(title(t), t));
  for (const w of weather) wx.add(new Option(title(w), w));

  function render() {
    const pair = [...new Set([before.value, after.value])].map(id => runs.find(run => run.id === id));
    main.replaceChildren();
    status.textContent = pair.map(run => stage(run) + " · " + run.views.T1.capturedAt.slice(0, 10)
      + " · " + run.backend + " · seed " + run.seed).join("  /  ") +
      ". L is average frame brightness from 0 to 255. Wet means damp pavement without falling rain.";
    for (const t of times) for (const w of weather) {
      if ((time.value && time.value !== t) || (wx.value && wx.value !== w)) continue;
      const heading = document.createElement("h2");
      heading.textContent = t + " · " + w;
      const section = document.createElement("section");
      for (const turn of ["T1", "T5"]) for (const run of pair) section.append(frame(run, turn, t + "-" + w));
      main.append(heading, section);
    }
  }

  function populate() {
    const sets = runs.filter(run => run.track === track.value);
    for (const menu of [before, after]) {
      menu.replaceChildren();
      for (const run of sets) menu.add(new Option(title(stage(run)), run.id));
    }
    after.selectedIndex = sets.length - 1;
    render();
  }

  track.value = runs.find(run => run.track === "monaco")?.track ?? runs[0].track;
  track.onchange = populate;
  for (const menu of [before, after, time, wx]) menu.onchange = render;
  populate();
}

fetch("index.json").then(response => response.json()).then(start).catch(() => {
  status.textContent = "Could not load the lighting archive. Reload this page over HTTP.";
});
