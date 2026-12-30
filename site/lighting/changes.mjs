const times = ["dawn", "day", "dusk", "night"];
const weather = ["dry", "wet", "rain", "storm", "overcast", "fog"];
const names = {abudhabi:"Abu Dhabi", cota:"COTA", redbull:"Red Bull Ring", vegas:"Las Vegas",
  jacarepagua:"Jacarepaguá", nurburgring:"Nürburgring", magnycours:"Magny-Cours", mexico:"Mexico City"};
const title = value => names[value] || value.replaceAll("_", " ").replace(/\b\w/g, c => c.toUpperCase());
const highlights = ["istanbul/T1/night-dry", "shanghai/T1/dawn-wet", "jerez/T1/night-dry",
  "baku/T5/night-fog", "jacarepagua/T5/night-dry", "estoril/T1/dusk-dry", "vegas/T5/dusk-storm", "donington/T1/night-dry"];
const size = 18;

// Use only matched capture setups. Reused cells retain the same content hash.
export function historyOf(runs) {
  const groups = new Map(), numbers = new Map();
  for (const run of runs) {
    const {track, backend, tier, seed, viewport, renderScale} = run;
    const pass = (numbers.get(track) || 0) + 1;
    numbers.set(track, pass);
    for (const turn of ["T1", "T5"]) {
      const {camera, cells, capturedAt} = run.views[turn];
      const setup = JSON.stringify([track, backend, tier, seed, viewport.width, viewport.height,
        renderScale, turn, camera.eye, camera.target, camera.fov, camera.far]);
      for (const [key, cell] of Object.entries(cells)) {
        const group = setup + "/" + key;
        if (!groups.has(group)) {
          const [time, weather] = key.split("-");
          const rank = highlights.indexOf([track, turn, key].join("/"));
          groups.set(group, {track, turn, time, weather, rank:rank < 0 ? Infinity : rank, shots:[]});
        }
        groups.get(group).shots.push({...cell, pass, capturedAt});
      }
    }
  }
  const latest = [], steps = [];
  for (const item of groups.values()) {
    const {shots} = item;
    const make = (before, after) => ({...item, before, after, delta:after.meanL - before.meanL});
    if (shots[0].sha256 !== shots.at(-1).sha256) latest.push(make(shots[0], shots.at(-1)));
    for (let i = 1; i < shots.length; i++) {
      if (shots[i-1].sha256 !== shots[i].sha256) steps.push(make(shots[i-1], shots[i]));
    }
  }
  return {latest, steps};
}

export function selectChanges(items, filters) {
  const {order} = filters;
  return items.filter(item => ["track","turn","time","weather"].every(k => !filters[k] || filters[k] === item[k]))
    .sort((a,b) => {
      const priority = order === "recent" ? b.after.capturedAt.localeCompare(a.after.capturedAt)
        : order === "delta" ? Math.abs(b.delta) - Math.abs(a.delta)
        : order === "track" ? 0 : a.rank - b.rank;
      return priority || title(a.track).localeCompare(title(b.track)) ||
        times.indexOf(a.time) - times.indexOf(b.time) ||
        weather.indexOf(a.weather) - weather.indexOf(b.weather) ||
        a.turn.localeCompare(b.turn) || a.after.pass - b.after.pass;
    });
}

const get = id => document.getElementById(id);
const path = cell => "images/" + cell.sha256 + ".png";
const label = row => title(row.track) + " · " + row.turn;
const condition = row => title(row.time) + " · " + title(row.weather);
const reading = (a,b) => "Brightness " + a.meanL.toFixed(1) + " → " + b.meanL.toFixed(1);
function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function start(runs) {
  const history = historyOf(runs);
  const params = new URLSearchParams(location.search);
  const fields = ["track","turn","time","weather","order"].map(get);
  const tracks = [...new Set(history.steps.map(r => r.track))].sort((a,b) => title(a).localeCompare(title(b)));
  for (const [id, values] of [["track",tracks],["time",times],["weather",weather]]) {
    for (const value of values) get(id).add(new Option(title(value),value));
  }
  const viewer = get("viewer");
  let mode = params.get("mode") === "steps" ? "steps" : "latest";
  let page = Number.parseInt(params.get("page"),10) || 1, rows, active;
  for (const field of fields) {
    if ([...field.options].some(o => o.value === params.get(field.id))) field.value = params.get(field.id);
    field.onchange = () => render(1);
  }
  get("total").textContent = runs.length + " passes · " + tracks.length + " circuits with changes";
  function card(row,index) {
    const button = el("button","card");
    const top = el("div","row");
    top.append(el("b","",label(row)),el("small","",condition(row)));
    const pair = el("div","pair");
    for (const [i,cell] of [row.before,row.after].entries()) {
      const figure = el("figure"), img = el("img");
      img.loading = "lazy";
      img.alt = "";
      img.src = path(cell);
      figure.append(img,el("span",i ? "tag after" : "tag",i ? "After" : "Before"));
      pair.append(figure);
    }
    const meta = el("div","row meta");
    meta.append(el("span","","Pass " + row.before.pass + " → " + row.after.pass),
      el("span","",reading(row.before,row.after)),el("span","delta","Inspect ↗"));
    button.append(top,pair,meta);
    button.onclick = () => show(index);
    return button;
  }
  function render(request) {
    const filters = Object.fromEntries(fields.map(f => [f.id,f.value]));
    rows = selectChanges(history[mode],filters);
    const pages = Math.max(1,Math.ceil(rows.length / size));
    page = Math.max(1,Math.min(pages,request));
    const offset = (page-1)*size;
    get("grid").replaceChildren(...rows.slice(offset,offset+size).map((row,i) => card(row,offset+i)));
    const circuits = new Set(rows.map(r => r.track)).size;
    const unit = mode === "steps" ? "revision" : "changed view";
    get("status").textContent = rows.length ? (offset+1) + "–" + Math.min(offset+size,rows.length) + " of " +
      rows.length + " " + unit + (rows.length === 1 ? "" : "s") + " · " +
      circuits + (circuits === 1 ? " circuit" : " circuits") : "No changes match this selection. Try another filter.";
    for (const key of ["latest","steps"]) get(key).setAttribute("aria-pressed",String(mode === key));
    get("previous").disabled = page === 1;
    get("next").disabled = page === pages;
    get("page").textContent = page + " / " + pages;
    const query = new URLSearchParams({mode,page});
    for (const f of fields) if (f.value) query.set(f.id,f.value);
    get("share").href = "?" + query;
    if (location.protocol !== "file:") window.history.replaceState(null,"","?" + query);
  }
  function split(value) {
    get("slide").value = value;
    get("stage").style.setProperty("--cut",value + "%");
  }
  function show(index) {
    if (!rows[index]) return;
    active = index;
    const row = rows[index];
    get("heading").textContent = label(row) + " · " + condition(row);
    get("position").textContent = (index+1) + " / " + rows.length;
    get("prevShot").disabled = !index;
    get("nextShot").disabled = index === rows.length-1;
    const passes = get("passes");
    passes.replaceChildren();
    function compare(a,b,button) {
      get("early").src = path(a);
      get("late").src = path(b);
      get("left").textContent = "Before · " + a.pass;
      get("right").textContent = "After · " + b.pass;
      get("reading").textContent = reading(a,b);
      for (const node of passes.children) node.setAttribute("aria-pressed", String(node === button));
      split(50);
    }
    function choice(a,b) {
      const button = el("button","",a.pass + " → " + b.pass);
      button.onclick = () => compare(a,b,button);
      passes.append(button);
      return button;
    }
    const selected = choice(row.before,row.after);
    const first = row.shots[0];
    for (const [i,shot] of row.shots.entries()) {
      if (!i || shot.sha256 === row.shots[i-1].sha256 || shot.sha256 === first.sha256) continue;
      if (row.before === first && row.after.sha256 === shot.sha256) continue;
      choice(first,shot);
    }
    get("passes").previousElementSibling.hidden = passes.children.length === 1;
    passes.hidden = passes.children.length === 1;
    compare(row.before,row.after,selected);
    if (!viewer.open) viewer.showModal();
    viewer.scrollTop = 0;
  }
  get("close").onclick = () => viewer.close();
  get("slide").oninput = e => split(e.target.value);
  get("centre").onclick = () => split(50);
  get("prevShot").onclick = () => show(active-1);
  get("nextShot").onclick = () => show(active+1);
  viewer.onclose = () => {
    const next = Math.floor(active/size)+1;
    if (page !== next) render(next);
    get("grid").children[active%size]?.focus();
  };
  for (const key of ["latest","steps"]) get(key).onclick = () => { mode = key; render(1); };
  get("clear").onclick = () => { for (const field of fields) field.selectedIndex=0; render(1); };
  for (const [id,step] of [["previous",-1],["next",1]]) get(id).onclick = () => {
    render(page+step);
    get("stats").scrollIntoView();
  };
  render(page);
}
if (typeof document !== "undefined") {
  fetch("index.json", {cache:"no-cache"}).then(r => r.json()).then(start).catch(() => {
    get("status").textContent = "Could not read the capture history. Reload the gallery to try again.";
  });
}
