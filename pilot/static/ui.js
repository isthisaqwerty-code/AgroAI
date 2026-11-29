"use strict";

const $ = id => document.getElementById(id);
const text = (id, value) => { $(id).textContent = value; };
const node = (tag, value = "", css = "") => {
  const element = document.createElement(tag);
  element.textContent = value;
  if (css) element.className = css;
  return element;
};
const geometry = (west, south, east, north) => ({
  type:"Polygon", coordinates:[[[west,north],[east,north],[east,south],[west,south],[west,north]]]
});
const demoBounds = {west:69.1262,south:41.2372,east:69.1288,north:41.2386};
const sample = {id:"demo", crop:"apple", geometry:geometry(...Object.values(demoBounds)), notes:[]};
function readLocal(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
let language = localStorage.getItem("agroai.language") === "uz" ? "uz" : "ru";
const t = key => localization[language][key] || localization[language].generic;
function storedFields(key) {
  const rows = readLocal(key, []);
  return Array.isArray(rows) ? rows.filter(row => row && typeof row.id === "string" &&
    row.id !== "demo" && typeof row.name === "string" && validGeometry(row.geometry) && Array.isArray(row.notes)) : [];
}
const fields = new Map(storedFields("agroai.fields").map(row => [row.id,row]));
const reports = new Map();
let current = fields.has(localStorage.getItem("agroai.field")) ? localStorage.getItem("agroai.field") : "demo";
const selected = () => current === "demo" ? sample : fields.get(current);
const fieldName = field => field.id === "demo" ? t("example") : field.name;
const tg = window.Telegram?.WebApp;
let config = {}, subscriptions = new Set(), session = null;
let profile = "";
const profileKey = key => profile ? `agroai.${profile}.${key}` : `agroai.${key}`;
let photoFile, photoURL, photoResult, photoResultContext, pendingField, drawing, scanMessage;
let gpsWatch = null, notePoint = null;
let activeLayer = "satellite";
const map = L.map("map", {zoomControl:false}).setView([41.237,69.122], 15);
L.control.zoom({position:"bottomright"}).addTo(map);
const layers = {
  satellite:L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
    maxZoom:19, attribution:"Tiles © Esri"
  }).addTo(map),
  streets:L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom:19, attribution:"&copy; OpenStreetMap contributors"
  })
};
const overlays = L.featureGroup().addTo(map);
const drawingLayer = L.featureGroup().addTo(map);

function setStatus(id, key, suffix = "") {
  text(id, key ? t(key) + suffix : "");
}

function persist() {
  try {
    localStorage.setItem(profileKey("fields"), JSON.stringify([...fields.values()]));
    localStorage.setItem(profileKey("field"), current);
  } catch {
    setStatus("scan-status", "localError");
  }
}

function pickField(id) {
  finishDrawing();
  text("weather-out","");
  current = id;
  scanMessage = null;
  $("crop").value = selected().crop;
  $("note").value = "";
  clearPhoto();
  persist();
  render(true);
}

function renderLanguage() {
  document.documentElement.lang = language;
  $("language").value = language;
  document.querySelectorAll("[data-i]").forEach(element => { element.textContent = t(element.dataset.i); });
  document.title = `AgroAI — ${t("title")}`;
  updateDrawing();
  render();
  if ($("account-dialog").open) renderAccount();
}

function render(fit = false) {
  const field = selected(), report = reports.get(current);
  $("field").replaceChildren(...[sample,...fields.values()].map(item => new Option(fieldName(item),item.id)));
  $("field").value = current;
  $("reshape").disabled = current === "demo";
  text("field-name",fieldName(field));
  text("journal-field",fieldName(field));
  text("photo-field",fieldName(field));
  text("mode",t(report?.source === "demo" ? "demo" : report ? "live" : "pending"));
  text("map-caption",t(activeLayer));
  text("trend-description",report ? t(report.source === "demo" ? "demoInfo" : "realInfo") : t("noScan"));
  const history = report?.history || [];
  const slider = $("scene-index");
  $("scene-control").hidden = !history.length;
  slider.max = Math.max(0,history.length-1);
  slider.value = report?.selectedIndex ?? slider.max;
  slider.disabled = history.length < 2;
  showMeasurement(history[Number(slider.value)]);
  $("subscribe").textContent = t(subscriptions.has(current) ? "unsubscribe" : "subscribe");
  if (scanMessage) setStatus("scan-status", scanMessage.key, scanMessage.suffix);
  else setStatus("scan-status", "");
  drawMap(field, report, fit);
  drawAlert(report);
  drawChart(report?.history || [],Boolean(report));
  displayNotes();
  if (photoResult) displayPhotoResult(photoResult);
}

function showMeasurement(point) {
  text("scene-date",point?.date || "");
  $("metrics").hidden = !point;
  if (!point) return;
  $("scene-index").setAttribute("aria-valuetext",point.date);
  $("metrics").replaceChildren(...["ndvi","ndmi"].map(key => {
    const card = node("div","","metric");
    card.append(node("span",t(key)),node("b",point[key].toFixed(2)),node("small",key.toUpperCase()));
    card.style.setProperty("--reading", ((point[key]+1)*50)+"%");
    return card;
  }));
}
$("scene-index").oninput = event => {
  const report = reports.get(current);
  if (!report) return;
  report.selectedIndex = Number(event.target.value);
  showMeasurement(report.history[report.selectedIndex]);
};

function drawMap(field, report, fit) {
  overlays.clearLayers();
  const bounds = L.geoJSON(field.geometry, {
    style:{color:"#e1f885",weight:3,fillColor:"#a6cc58",fillOpacity:.23,dashArray:"6 4"}
  }).addTo(overlays).getBounds();
  for (const zone of report?.zones || []) {
    const stressed = zone.id === report.alert?.zone;
    const layer = L.geoJSON(zone.geometry, {interactive:false,style:{
      color:stressed ? "#ffda7a" : "#d8ecaa",weight:stressed ? 2 : 1,
      fillColor:stressed ? "#e9ab3f" : "#b5d374", fillOpacity:stressed ? .55 : .12
    }}).addTo(overlays);
    const center = zone.coordinates ? L.latLng(zone.coordinates[1],zone.coordinates[0]) : layer.getBounds().getCenter();
    L.circleMarker(center,{radius:stressed ? 5 : 3,color:"#293927",fillColor:stressed ? "#ffe49b" : "#e3f6b6",
      fillOpacity:1,weight:1,interactive:false}).bindTooltip(node("span",zone.id),{permanent:true,direction:"center",className:"zone-tooltip"}).addTo(overlays);
  }
  for (const note of field.notes || []) if (note.point) L.circleMarker([note.point.lat,note.point.lng],{radius:6,color:"#2563eb"}).bindTooltip(node("span",note.date.slice(0,10))).addTo(overlays);
  if (fit) map.fitBounds(bounds,{padding:[24,30],maxZoom:16});
}

function drawAlert(report) {
  const box = $("alert"), alert = report?.alert;
  box.classList.toggle("neutral",!alert);
  box.replaceChildren();
  if (!alert) {
    let key = "noScan";
    if (report) key = !report.history.length ? "empty" : report.zones.some(zone =>
      zone.history?.length >= 4 && zone.history.at(-1).date === report.history.at(-1).date) ? "quiet" : "tooFew";
    box.append(node("strong",t(key)));
    return;
  }
  const [lon,lat] = alert.coordinates;
  const route = node("a",t("directions"));
  route.href = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`;
  route.target = "_blank";
  route.rel = "noopener noreferrer";
  const mapFocus = node("button",t("mapFocus"));
  mapFocus.onclick = () => { map.flyTo([lat,lon],17,{animate:!matchMedia("(prefers-reduced-motion: reduce)").matches,duration:0.75}); $("map").scrollIntoView({block:"nearest"}); };
  const inspect = node("a",t("inspect"));
  inspect.href = "#scout";
  box.append(node("strong",`${t("zone")} ${alert.zone} · ${t(alert.metric)} −${Math.round(alert.drop * 100)}%`),
    node("p",t("alertText")),node("p",`${alert.date} · ${lat.toFixed(5)}, ${lon.toFixed(5)}`),mapFocus,route,inspect);
}

function drawChart(history, scanned) {
  const chart = $("chart"), observations = $("observations");
  chart.replaceChildren();
  observations.replaceChildren();
  if (!history.length) {
    chart.append(node("p",t(scanned ? "empty" : "noScan")));
    return;
  }
  const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("viewBox","0 0 640 180");
  svg.setAttribute("role","img");
  svg.setAttribute("aria-label",`${t("trend")} · NDVI / NDMI`);
  const add = (tag, attrs, content = "") => {
    const item = document.createElementNS(svg.namespaceURI,tag);
    for (const [key,value] of Object.entries(attrs)) item.setAttribute(key,value);
    item.textContent = content;
    svg.append(item);
  };
  const all = history.flatMap(point => [point.ndvi,point.ndmi]);
  const min = Math.max(-1,Math.floor((Math.min(...all)-.09)*5)/5);
  const max = Math.min(1,Math.ceil((Math.max(...all)+.09)*5)/5);
  const y = n => 145 - 128 * (n-min)/(max-min);
  const first = Date.parse(history[0].date), last = Date.parse(history.at(-1).date);
  const x = point => last === first ? 325 : 45 + 550 * ((Date.parse(point.date)-first)/(last-first));
  for (let tick=0; tick<=4; tick++) {
    const n = min + (max-min)*tick/4, pos = y(n);
    add("line",{x1:45,x2:595,y1:pos,y2:pos,stroke:"#dfe4d7"});
    add("text",{x:40,y:pos+4,fill:"#566456","text-anchor":"end","font-size":12},n.toFixed(2));
  }
  for (const [key,color] of [["ndvi","#38754d"],["ndmi","#a97235"]]) {
    add("polyline",{points:history.map(point => `${x(point)},${y(point[key])}`).join(" "),fill:"none",stroke:color,"stroke-width":2.5});
    for (const point of history) add("circle",{cx:x(point),cy:y(point[key]),r:3.5,fill:color});
  }
  add("text",{x:45,y:169,fill:"#566456","font-size":12},history[0].date);
  if (last !== first) add("text",{x:595,y:169,fill:"#566456","text-anchor":"end","font-size":12},history.at(-1).date);
  chart.append(svg);
  const table = node("table"), head = node("tr");
  [t("date"),"NDVI","NDMI",t("validPixels"),t("coverage")].forEach(label => head.append(node("th",label)));
  table.append(head);
  for (const point of [...history].reverse()) {
    const row = node("tr");
    const cell = node("td",point.date);
    if (point.scene) cell.title = point.scene;
    row.append(cell,...[point.ndvi.toFixed(3),point.ndmi.toFixed(3),point.validPixels,`${Math.round(point.coverage*100)}%`].map(item => node("td",item)));
    table.append(row);
  }
  observations.append(table);
}

function validGeometry(geo) {
  if (geo?.type !== "Polygon" || !Array.isArray(geo.coordinates) || !geo.coordinates.length) return false;
  let size = 0;
  for (const ring of geo.coordinates) {
    if (!Array.isArray(ring) || ring.length < 4) return false;
    size += ring.length;
    if (!ring.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
      && Math.abs(p[0]) <= 180 && p[1] >= -70 && p[1] <= 75)) return false;
    if (!ring[0].every((n,i) => n === ring.at(-1)[i])) return false;
    const area = ring.reduce((acc,[x,y],index) => index ? acc + ring[index-1][0]*y - x*ring[index-1][1] : acc,0);
    if (Math.abs(area) < 1e-10) return false;
  }
  return size <= 1500;
}

function updateDrawing() {
  $("drawbar").hidden = !drawing;
  if (!drawing) return;
  drawingLayer.clearLayers();
  const points = drawing.points;
  const style = {color:"#e1f885",weight:3,interactive:false};
  if (points.length >= 2) L.polyline(points,style).addTo(drawingLayer);
  for (const point of points) L.circleMarker(point,{...style,radius:4}).addTo(drawingLayer);
  text("drawtext",`${t("drawing")} · ${points.length}`);
  $("finish").disabled = points.length < 3;
  $("undo").disabled = !points.length;
}

function beginDrawing(editing) {
  finishDrawing();
  drawing = {points:[],editing};
  map.getContainer().style.cursor = "crosshair";
  updateDrawing();
}

function finishDrawing() {
  if (gpsWatch !== null) navigator.geolocation.clearWatch(gpsWatch);
  gpsWatch = null;
  drawing = null;
  map.getContainer().style.cursor = "";
  drawingLayer.clearLayers();
  updateDrawing();
}

function promptField(geo, name="", crop="apple") {
  pendingField = geo;
  $("new-name").value = name.slice(0,80);
  $("new-crop").value = crop;
  $("field-dialog").showModal();
}

function setScanMessage(key,suffix = "") {
  scanMessage = {key,suffix};
  setStatus("scan-status",key,suffix);
}

function backendPath(path) {
  return path.startsWith("/api/") && location.hostname.endsWith(".netlify.app") ? "https://agroai-field-monitor.onrender.com" + path : path;
}

async function api(path,options={}) {
  let response, raw;
  try {
    response = await fetch(backendPath(path),{signal:AbortSignal.timeout(path === "/api/scan" ? 180000 : 90000),...options});
    raw = await response.text();
  } catch (error) {
    throw new Error(error.name === "TimeoutError" ? "slowServer" : "networkDown");
  }
  let data;
  try { data = raw ? JSON.parse(raw) : {}; } catch { throw new Error("invalidReply"); }
  if (!response.ok) throw new Error(typeof data?.detail === "string" ? data.detail : response.status === 429 ? "scan_busy" : "generic");
  return data;
}
const post = (path,data) => api(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});

function clearPhoto() {
  notePoint = null; text("geo-status","");
  photoFile = photoResult = photoResultContext = undefined;
  $("photo").value = "";
  $("photo-preview").hidden = true;
  $("photo-preview").removeAttribute("src");
  if (photoURL) URL.revokeObjectURL(photoURL);
  photoURL = undefined;
  setStatus("photo-status","");
}

function displayPhotoResult(result) {
  const status = $("photo-status");
  status.replaceChildren(node("span",t(result.status)));
  if (result.matches.length) {
    const list = node("ul");
    result.matches.forEach(match => list.append(node("li",`${symptomName(match.label)} · ${Math.round(match.confidence * 100)}%`)));
    status.append(list,node("p", t(result.matches[0].label.toLowerCase().includes("healthy") ? "healthyPlan" : "inspectPlan")));
    const label=result.matches[0].label;
    if(!/healthy/i.test(label)) {
      const share=node("a",language==="ru"?"Отправить результат своему агроному в Telegram":"Natijani Telegram orqali agronomga yuborish");
      share.href="https://t.me/share/url?"+new URLSearchParams({url:location.origin,text:t($("crop").value)+" · "+symptomName(label)+"?"});
      share.target="_blank";share.rel="noopener noreferrer";status.append(share);
    }
  }
}

function displayNotes() {
  const notes = $("notes");
  notes.replaceChildren();
  if (!selected().notes?.length) notes.append(node("p",t("noNotes")));
  for (const note of [...(selected().notes || [])].reverse()) {
    const entry = node("div","","note");
    entry.append(node("small",`${note.date.slice(0,10)} · ${t(note.crop)} · ${t(note.part)}${note.zone ? ` · ${note.zone}` : ""}`));
    if (note.point) entry.append(node("small", [note.point.lat,note.point.lng].map(v=>v.toFixed(5)).join(", ")));
    if (note.value) entry.append(node("div",note.value));
    for (const match of note.matches || []) entry.append(node("div",`${symptomName(match.label)} · ${Math.round(match.confidence*100)}%`));
    notes.append(entry);
  }
}

function updatePhotoContext() {
  photoResult = photoResultContext = undefined;
  setStatus("photo-status","");
}

function supabase(path,options={}) {
  return api(`${config.supabaseUrl.replace(/\/$/,"")}${path}`,{
    ...options,headers:{apikey:config.supabaseKey,"Content-Type":"application/json",...options.headers}
  });
}
function renderAccount(message) {
  const ready = config.supabaseUrl && config.supabaseKey;
  $("login-fields").hidden = !ready || Boolean(session);
  $("sync-actions").hidden = !session;
  const status = message || (session ? `${t("signedIn")} ${session.user.email}` : t(ready ? "cloudReady" : "localMode"));
  text("account-status",status);
}

function switchProfile(userId = "") {
  persist();
  profile = userId;
  fields.clear();
  for (const row of storedFields(profileKey("fields"))) fields.set(row.id, row);
  for (const id of reports.keys()) if (id !== "demo") reports.delete(id);
  const saved = localStorage.getItem(profileKey("field"));
  pickField(fields.has(saved) ? saved : "demo");
}

function mergeFields(remote) {
  for (const row of remote) {
    if (!row || typeof row.id !== "string" || row.id === "demo" || typeof row.name !== "string"
      || !validGeometry(row.geometry) || !Array.isArray(row.notes)) continue;
    const local = fields.get(row.id);
    if (!local) {
      fields.set(row.id,row);
      continue;
    }
    const winner = (local.updatedAt || "") >= (row.updatedAt || "") ? local : row;
    const combined = new Map([...row.notes,...local.notes].map(note => [note.id,note]));
    fields.set(row.id,{...winner,notes:[...combined.values()].sort((a,b)=>a.date.localeCompare(b.date)).slice(-100)});
  }
}
async function syncState() {
  if (!session) return;
  const headers = {Authorization:`Bearer ${session.access_token}`};
  const rows = await supabase("/rest/v1/agroai_state?select=fields",{headers});
  mergeFields(rows[0]?.fields || []);
  await supabase("/rest/v1/agroai_state?on_conflict=user_id",{method:"POST",
    headers:{...headers,Prefer:"resolution=merge-duplicates"},
    body:JSON.stringify({user_id:session.user.id,fields:[...fields.values()],updated_at:new Date().toISOString()})});
  persist();
  render();
}

$("language").onchange = event => {
  language = event.target.value;
  localStorage.setItem("agroai.language",language);
  renderLanguage();
};
$("field").onchange = event => pickField(event.target.value);
$("layer").onclick = () => {
  map.removeLayer(layers[activeLayer]);
  activeLayer = activeLayer === "satellite" ? "streets" : "satellite";
  layers[activeLayer].addTo(map);
  text("map-caption",t(activeLayer));
};
$("add").onclick = () => { beginDrawing(false); $("map").scrollIntoView({block:"nearest"}); };
$("reshape").onclick = () => beginDrawing(true);
$("undo").onclick = () => { drawing.points.pop(); updateDrawing(); };
$("cancel").onclick = finishDrawing;
map.on("click", event => {
  if (!drawing || drawing.points.length >= 1499) return;
  drawing.points.push(event.latlng);
  updateDrawing();
});
$("finish").onclick = async () => {
  const points = drawing.points.map(point => [point.lng,point.lat].map(n => +n.toFixed(7)));
  const geo = {type:"Polygon",coordinates:[[...points,points[0]]]};
  if (!validGeometry(geo)) { setScanMessage("invalidGeo"); return; }
  if (drawing.editing) {
    if (subscriptions.has(current)) {
      try { await toggleSubscription(false); } catch (error) { setScanMessage(error.message); return; }
    }
    Object.assign(selected(),{geometry:geo,updatedAt:new Date().toISOString()});
    reports.delete(current);
    pickField(current);
  } else {
    finishDrawing();
    promptField(geo);
  }
};
$("import").onclick = () => $("geo-file").click();
$("geo-file").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = "";
  try {
    if (file.size > 512000) throw new Error();
    let data = JSON.parse(await file.text());
    if (data.type === "FeatureCollection" && data.features?.length === 1) data = data.features[0];
    const geo = data.type === "Feature" ? data.geometry : data;
    if (!validGeometry(geo)) throw new Error();
    finishDrawing();
    promptField(geo,data.properties?.name || file.name.replace(/\.[^.]+$/,""),
      ["apple","grape","tomato","strawberry"].includes(data.properties?.crop) ? data.properties.crop : "apple");
  } catch { setScanMessage("invalidGeo"); }
};
$("export").onclick = () => {
  const field = selected();
  const feature = {type:"Feature",properties:{name:fieldName(field),crop:field.crop},geometry:field.geometry};
  const url = URL.createObjectURL(new Blob([JSON.stringify(feature,null,2)],{type:"application/geo+json"}));
  const link = node("a");
  link.href = url;
  link.download = `${fieldName(field).replace(/[\\/:*?"<>|]/g,"-")}.geojson`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url),3000);
};
$("field-form").onsubmit = event => {
  event.preventDefault();
  const name = $("new-name").value.trim();
  if (!name) { $("new-name").setCustomValidity(t("enterName")); $("new-name").reportValidity(); return; }
  const id = crypto.randomUUID();
  fields.set(id,{id,name,crop:$("new-crop").value,geometry:pendingField,notes:[],updatedAt:new Date().toISOString()});
  $("field-dialog").close();
  pickField(id);
};
$("new-name").oninput = () => $("new-name").setCustomValidity("");
document.querySelectorAll("[data-close]").forEach(button => {
  button.onclick = () => $(button.dataset.close).close();
});
function validateReport(report) {
  const coord = p => Array.isArray(p) && p.length===2 && p.every(Number.isFinite);
  const observation = p => p && Number.isFinite(Date.parse(p.date)) && ["ndvi","ndmi"].every(k=>Number.isFinite(p[k]) && Math.abs(p[k])<=1) && Number.isInteger(p.validPixels) && Number.isFinite(p.coverage);
  const polygon = g => validGeometry(g) || (g?.type==="MultiPolygon" && Array.isArray(g.coordinates) &&
    g.coordinates.length && g.coordinates.every(coordinates=>validGeometry({type:"Polygon",coordinates})));
  const zone = z => z && typeof z.id==="string" && polygon(z.geometry) && coord(z.coordinates) &&
    Array.isArray(z.history) && z.history.every(observation);
  const alert = report?.alert;
  if (report?.source !== "sentinel-2" || !Array.isArray(report.history) || !report.history.every(observation) ||
      !Array.isArray(report.zones) || !report.zones.every(zone) || !Number.isInteger(report.scenesChecked) ||
      (alert && (!coord(alert.coordinates) || !Number.isFinite(alert.drop) || !["ndvi","ndmi"].includes(alert.metric)))) {
    throw new Error("invalidReply");
  }
}

$("scan").onclick = async () => {
  const id = current, geo = selected().geometry;
  if ($("scan").disabled) return;
  $("scan").disabled = true;
  $("field-report").setAttribute("aria-busy","true");
  setScanMessage("scanLoading");
  try {
    const report = await post("/api/scan",{geometry:geo,days:Number($("days").value)});
    validateReport(report);
    const fieldNow = id === "demo" ? sample : fields.get(id);
    if (fieldNow?.geometry !== geo) return;
    reports.set(id,report);
    if (id === current) {
      setScanMessage(report.history.length ? "scanDone" : "empty",report.history.length
        ? ` · ${report.scenesChecked}${report.failedScenes ? ` · ${t("partial")} ${report.failedScenes}` : ""}` : "");
      render();
    }
  } catch (error) {
    if (id === current) setScanMessage(error.message);
  } finally { $("scan").disabled = false; $("field-report").removeAttribute("aria-busy"); }
};
async function toggleSubscription(enabled) {
  if (current === "demo") throw new Error("demoSubscription");
  if (!config.telegram) throw new Error("telegram_unconfigured");
  if (!tg?.initData) throw new Error("open_in_telegram");
  const id = current, field = selected();
  await post("/api/telegram/subscription",{initData:tg.initData,fieldId:id,name:field.name,
    geometry:field.geometry,language,enabled});
  if (enabled) subscriptions.add(id);
  else subscriptions.delete(id);
}
$("subscribe").onclick = async () => {
  const enabled = !subscriptions.has(current);
  $("subscribe").disabled = true;
  try {
    await toggleSubscription(enabled);
    setScanMessage(enabled ? "subscribed" : "unsubscribed");
    render();
  } catch (error) { setScanMessage(error.message); }
  finally { $("subscribe").disabled = false; }
};
$("photo").onchange = event => choosePhoto(event.target.files[0]);
function choosePhoto(chosen) {
  clearPhoto();
  if (!chosen) return;
  if (chosen.size > 8*1024*1024) { setStatus("photo-status","photo_too_large"); return; }
  if (!["image/jpeg","image/png","image/webp"].includes(chosen.type)) {
    setStatus("photo-status","invalid_photo"); return;
  }
  photoFile = chosen;
  photoURL = URL.createObjectURL(chosen);
  $("photo-preview").src = photoURL;
  $("photo-preview").hidden = false;
};
$("run-example").onclick = async () => {
  const name = $("example-photo").value;
  const fieldId = current;
  $("run-example").disabled = true;
  try {
    const response = await fetch(backendPath("/api/examples/" + name));
    if (!response.ok) throw new Error();
    const blob = await response.blob();
    if (current !== fieldId) return;
    $("crop").value = name.split("-")[0];
    $("part").value = "leaf";
    choosePhoto(new File([blob],name + ".jpg",{type:"image/jpeg"}));
    await $("diagnose").onclick();
  } catch { setStatus("photo-status","generic"); }
  finally { $("run-example").disabled = false; }
};
$("crop").onchange = updatePhotoContext;
$("part").onchange = updatePhotoContext;
$("diagnose").onclick = async () => {
  if (!photoFile) { setStatus("photo-status","photoChoose"); return; }
  if (["wheat","cotton","melon","onion"].includes($("crop").value)) {setStatus("photo-status","recordOnly");return;}
  const context = [current,photoFile,$("crop").value,$("part").value];
  const isSame = () => context.every((value,index) => value === [current,photoFile,$("crop").value,$("part").value][index]);
  $("diagnose").disabled = true;
  setStatus("photo-status","photoLoad");
  const data = new FormData();
  data.append("image",photoFile);
  try {
    const result = config.photoModel === false ? {status:"model_unconfigured",matches:[]}
      : await api(`/api/photo?crop=${context[2]}&part=${context[3]}`,{method:"POST",body:data});
    if (!isSame()) return;
    if (typeof result?.status !== "string" || !Array.isArray(result.matches) ||
      !result.matches.every(m => typeof m?.label === "string" && Number.isFinite(m.confidence))) throw new Error("invalidReply");
    photoResult = result;
    photoResultContext = context;
    displayPhotoResult(result);
  } catch (error) {
    if (isSame()) setStatus("photo-status",error.message);
  } finally { $("diagnose").disabled = false; }
};
$("save-note").onclick = () => {
  const field = selected(), value = $("note").value.trim(), crop = $("crop").value, part = $("part").value;
  const candidate = photoResultContext?.[0] === current && photoResultContext[2] === crop && photoResultContext[3] === part;
  const result = candidate ? photoResult : null;
  if (!value && !result) { setStatus("photo-status","noteRequired"); return; }
  const date = new Date().toISOString();
  field.notes = [...(field.notes || []),{id:crypto.randomUUID(),date,crop,part,value,
    point:notePoint,zone:null,matches:result?.matches || []}].slice(-100);
  field.updatedAt = date;
  $("note").value = "";
  clearPhoto();
  persist();
  render();
  setStatus("photo-status",current === "demo" ? "demoSaved" : "photoSaved");
};
$("account").onclick = () => { renderAccount(); $("account-dialog").showModal(); };
$("account-form").onsubmit = async event => {
  event.preventDefault();
  const email = $("email").value.trim(), password = $("password").value;
  if (!email || password.length < 8) { renderAccount(t("generic")); return; }
  const signup = event.submitter?.value === "signup";
  event.submitter.disabled = true;
  try {
    const response = await supabase(signup ? "/auth/v1/signup" : "/auth/v1/token?grant_type=password",
      {method:"POST",body:JSON.stringify({email,password})});
    $("password").value = "";
    if (!response.access_token) { renderAccount(t("checkEmail")); return; }
    session = response;
    switchProfile(session.user.id);
    renderAccount();
  } catch { renderAccount(t("generic")); }
  finally { event.submitter.disabled = false; }
};
$("sync").onclick = async () => {
  $("sync").disabled = true;
  $("logout").disabled = true;
  try { await syncState(); renderAccount(t("synced")); }
  catch { renderAccount(t("sync_unavailable")); }
  finally { $("sync").disabled = $("logout").disabled = false; }
};
$("logout").onclick = () => { session = null; switchProfile(); renderAccount(); };

tg?.ready();
tg?.expand();
$("crop").value = selected().crop;
renderLanguage();
render(true);
async function connect() {
  $("retry-connect").disabled = true;
  try {
    const result = await api("/api/config");
    if (typeof result?.telegram !== "boolean" || typeof result.photoModel !== "boolean") throw new Error("invalidReply");
    config = result;
    if (tg?.initData) {
      const identity = await api("/api/telegram/me",{headers:{"X-Telegram-Init-Data":tg.initData}});
      switchProfile("telegram-" + identity.id);
      $("account").hidden = true;
      $("profile-info").dataset.i = "tgProfile";
      text("profile-info",t("tgProfile"));
    }
    if (result.telegramBotUrl) {
      $("bot-link").href = result.telegramBotUrl;
      $("bot-link").hidden = false;
    }
    $("subscribe").hidden = !(result.telegram && tg?.initData);
    if (result.telegram && tg?.initData) {
      const response = await api("/api/telegram/subscriptions",{headers:{"X-Telegram-Init-Data":tg.initData}});
      subscriptions = new Set(response.fields);
      render();
    }
    $("connection").hidden = true;
  } catch (error) {
    $("connection").hidden = false;
    setStatus("connection-message",error.message);
  } finally { $("retry-connect").disabled = false; }
}
$("retry-connect").onclick = connect;
connect();
