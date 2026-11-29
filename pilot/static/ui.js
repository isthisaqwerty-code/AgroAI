"use strict";

const $ = id => document.getElementById(id);
const statusMessages=new Map();
const text = (id, value) => { statusMessages.delete(id); $(id).textContent = value; };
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
function validField(row) {
  return row && typeof row.id==="string" && row.id!=="demo" && typeof row.name==="string" &&
    validGeometry(row.geometry) && validMeasurements(row.measurements) && Array.isArray(row.notes) && row.notes.every(n=>
      n && typeof n.id==="string" && typeof n.date==="string" && Number.isFinite(Date.parse(n.date)) &&
      (!n.point || [n.point.lat,n.point.lng].every(Number.isFinite)) &&
      (!n.matches || (Array.isArray(n.matches) && n.matches.every(m=>typeof m?.label==="string" && Number.isFinite(m.confidence)))));
}
function storedFields(key) {
  const rows = readLocal(key, []);
  return Array.isArray(rows) ? rows.filter(validField) : [];
}
const fields = new Map(storedFields("agroai.fields").map(row => [row.id,row]));
const reports = new Map();
let current = fields.has(localStorage.getItem("agroai.field")) ? localStorage.getItem("agroai.field") : "demo";
const selected = () => current === "demo" ? sample : fields.get(current);
const fieldName = field => field.id === "demo" ? t("example") : field.name;
const tg = window.Telegram?.WebApp;
let config = {}, subscriptions = new Set(), session = null;
let profile = "", localProfile = "";
const localFieldsKey=()=>localProfile ? "agroai."+localProfile+".fields" : "agroai.fields";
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
  if(key)statusMessages.set(id,{key,suffix});
}

function persist() {
  try {
    mergeFields(storedFields(profileKey("fields")));
    localStorage.setItem(profileKey("fields"), JSON.stringify([...fields.values()]));
    localStorage.setItem(profileKey("field"), current);
    return true;
  } catch {
    setStatus("scan-status", "localError");
    return false;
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
  for(const [id,{key,suffix}] of statusMessages) $(id).textContent=t(key)+suffix;
  document.title = `AgroAI — ${t("title")}`;
  for(const [css,key] of [["in","zoomIn"],["out","zoomOut"]]) { const button=document.querySelector(".leaflet-control-zoom-"+css); if(button){button.title=t(key);button.setAttribute("aria-label",t(key));} }
  $("map").setAttribute("aria-label",t("map"));
  $("example-photo").setAttribute("aria-label",t("tryExample"));
  updateDrawing();
  render();
  if ($("account-dialog").open) renderAccount();
}

function render(fit = false) {
  const field = selected(), report = reports.get(current);
  $("journal-sync").hidden=!field.notes?.some(n=>!n.synced);
  $("field").replaceChildren(...[sample,...fields.values()].map(item => new Option(fieldName(item),item.id)));
  $("field").value = current;
  $("reshape").disabled = current === "demo";
  text("field-area",new Intl.NumberFormat(language,{maximumFractionDigits:3}).format(hectares(field.geometry))+" "+t("ha"));
  $("zone-key").hidden = !report?.zones?.length;
  text("field-name",fieldName(field));
  text("journal-field",fieldName(field));
  text("photo-field",fieldName(field));
  text("mode",t(report?.source === "demo" ? "demo" : report ? "live" : "pending"));
  text("map-caption",t(activeLayer));
  text("trend-description",report ? t("realInfo")+" "+report.resolution+(language==="ru"?" м":" m") : t("noScan"));
  const history = visibleScenes(report);
  const slider = $("scene-index");
  $("scene-control").hidden = !history.length;
  slider.max = Math.max(0,history.length-1);
  slider.value = Math.min(report?.selectedIndex ?? slider.max,Number(slider.max));
  slider.disabled = history.length < 2;
  showMeasurement(history[Number(slider.value)]);
  $("subscribe").textContent = t(subscriptions.has(current) ? "unsubscribe" : "subscribe");
  if (scanMessage) setStatus("scan-status", scanMessage.key, scanMessage.suffix);
  else setStatus("scan-status", "");
  renderTiles(field,report);
  drawMap(field, report, fit);
  drawAlert(report);
  drawChart(history);
  displayNotes();
  renderSensor();
  renderRisk(report);
  if (photoResult) displayPhotoResult(photoResult);
}

function visibleScenes(report) {
  return (report?.history || []).filter(point=>point.coverage>=Number($("min-cover").value));
}
$("min-cover").onchange=()=>{
  const report=reports.get(current);
  if (report) delete report.selectedIndex;
  render();
};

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
  showMeasurement(visibleScenes(report)[report.selectedIndex]);
};

function drawMap(field, report, fit) {
  overlays.clearLayers();
  const bounds = L.geoJSON(field.geometry, {
    style:{color:"#e1f885",weight:3,fillColor:"#a6cc58",fillOpacity:.23,dashArray:"6 4"}
  }).addTo(overlays).getBounds();
  drawAnalysisTiles(field, report);
  for (const note of field.notes || []) if (note.point) L.circleMarker([note.point.lat,note.point.lng],{radius:6,color:"#2563eb"}).bindTooltip(node("span",note.date.slice(0,10))).addTo(overlays);
  if (fit) map.fitBounds(bounds,{padding:[24,30],maxZoom:16});
}

function drawAlert(report) {
  const box = $("alert"), alert = report?.alert;
  box.classList.toggle("neutral",!alert);
  box.replaceChildren();
  if (!alert) {
    let key = "noScan";
    if (report) key = !report.history.length ? (report.zones.some(z=>z.history.length) ? "tilePartial" : "empty") : report.zones.some(zone =>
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

function drawChart(history) {
  const observations = $("observations");
  observations.replaceChildren();
  renderTimeline(reports.get(current),history);
  if (!history.length) return;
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

function addVertex(point) {
  if (!drawing || drawing.points.length >= 1499) return false;
  const points=drawing.points.map(p=>[p.lng,p.lat]);
  if (!canExtend(points,[point.lng,point.lat])) {setStatus("drawtext","crossing");return false;}
  drawing.points.push(point);
  updateDrawing();
  return true;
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
    response = await fetch(backendPath(path),{signal:AbortSignal.timeout(path === "/api/scan" || path.startsWith("/api/sensor/forecast") ? 180000 : 90000),...options});
    raw = await response.text();
  } catch (error) {
    throw new Error(error.name === "TimeoutError" ? "slowServer" : "networkDown");
  }
  let data;
  try { data = raw ? JSON.parse(raw) : {}; } catch {
    if(response.ok) throw new Error("invalidReply");
  }
  if (!response.ok) {
    const loading=path.startsWith("/api/photo?") && response.status===503;
    const message=loading?"model_loading":data?.detail;
    const error=new Error(typeof message==="string"?message:response.status===429?"scan_busy":"generic");
    error.status=response.status;
    const header=response.headers.get("Retry-After");
    if(header) {
      const delay=/^\d+$/.test(header)?Number(header):(Date.parse(header)-Date.now())/1000;
      if(Number.isFinite(delay))error.retryAfter=Math.max(delay,0);
    }
    throw error;
  }
  return data;
}
const post = (path,data) => api(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});

function clearPhoto() {
  notePoint = null; text("geo-status","");
  photoFile = photoResult = photoResultContext = undefined;
  $("photo").value = "";
  $("photo-preview").hidden = true;
  $("detection-preview").hidden = true;
  $("photo-preview").removeAttribute("src");
  if (photoURL) URL.revokeObjectURL(photoURL);
  photoURL = undefined;
  setStatus("photo-status","");
}

function displayPhotoResult(result) {
  drawDetections(result);
  statusMessages.delete("photo-status");
  const status = $("photo-status");
  status.replaceChildren(node("span",t(result.status)));
  if (!result.matches.length && Number.isFinite(result.confidence)) status.append(node("p",t("confidence")+" "+Math.round(result.confidence*100)+"%"));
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
    entry.append(node("small",t(note.synced?"cloudSaved":"localSaved")));
    if (note.resultStatus==="unknown") {
      entry.append(node("div",t("unknown")));
      if(Number.isFinite(note.confidence))entry.append(node("small",t("confidence")+" "+Math.round(note.confidence*100)+"%"));
    }
    if (note.reviewOutcome) entry.append(node("small",t("review_"+note.reviewOutcome)));
    if (note.value) entry.append(node("div",note.value));
    for (const match of note.matches || []) entry.append(node("div",`${symptomName(match.label)} · ${Math.round(match.confidence*100)}%`));
    notes.append(entry);
  }
}

function updatePhotoContext() {
  $("detection-preview").hidden=true;
  $("photo-preview").hidden=!photoURL;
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
  $("guest-choice").hidden = !session || !storedFields(localFieldsKey()).length;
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
    if (!validField(row)) throw new Error("invalidReply");
    const local = fields.get(row.id);
    if (!local) {
      fields.set(row.id,row);
      continue;
    }
    const winner = (local.updatedAt || "") >= (row.updatedAt || "") ? local : row;
    const combined = new Map(row.notes.map(note=>[note.id,note]));
    for (const note of local.notes) {
      const saved=combined.get(note.id);
      combined.set(note.id,{...note,synced:note.synced===true || saved?.synced===true});
    }
    const measurements=new Map((row.measurements||[]).map(m=>[m.id,m]));
    for(const item of local.measurements||[])measurements.set(item.id,item);
    fields.set(row.id,{...winner,measurements:[...measurements.values()].sort((a,b)=>a.asOf.localeCompare(b.asOf)).slice(-8),notes:[...combined.values()].sort((a,b)=>a.date.localeCompare(b.date))});
  }
}
async function syncState() {
  if (!session) return;
  const owner=session.user.id;
  const url="/rest/v1/agroai_state";
  const headers={Authorization:"Bearer "+session.access_token};
  if($("include-guest").checked)mergeFields(storedFields(localFieldsKey()));
  for(let attempt=0;attempt<3;attempt++){
    const rows=await supabase(url+"?select=fields,updated_at",{headers});
    if(profile!==owner || !Array.isArray(rows))throw new Error("sync_unavailable");
    mergeFields(rows[0]?.fields || []);
    const snapshot=Array.from(fields.values(),field=>({...field,notes:field.notes.map(note=>({...note,synced:true}))}));
    const payload={user_id:owner,fields:snapshot,updated_at:new Date().toISOString()};
    if(rows.length && Date.parse(payload.updated_at)<=Date.parse(rows[0].updated_at))
      payload.updated_at=new Date(Date.parse(rows[0].updated_at)+1).toISOString();
    const path=rows.length?url+"?user_id=eq."+owner+"&updated_at=eq."+encodeURIComponent(rows[0].updated_at):url;
    try {
      const changed=await supabase(path,{method:rows.length?"PATCH":"POST",headers:{...headers,Prefer:"return=representation"},
        body:JSON.stringify(payload)});
      if(!Array.isArray(changed)||!changed.length)continue;
      if(profile!==owner)throw new Error("sync_unavailable");
      mergeFields(changed[0].fields);
      if(!persist())throw new Error("localError");
      render();return;
    } catch(error) {if(error.status!==409)throw error;}
  }
  throw new Error("sync_unavailable");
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
  addVertex(event.latlng);
});
$("finish").onclick = async () => {
  const points = drawing.points.map(point => [point.lng,point.lat].map(n => +n.toFixed(7)));
  const geo = {type:"Polygon",coordinates:[[...points,points[0]]]};
  if (!validGeometry(geo)) { setStatus("drawtext","invalidGeo"); return; }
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
  text("map-error","");
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = "";
  try {
    if (file.size > 512000) throw new Error();
    let data = JSON.parse(await file.text());
    if (!data || data.crs) throw new Error();
    if (data.type === "FeatureCollection" && data.features?.length === 1) data = data.features[0];
    const geo = data.type === "Feature" ? data.geometry : data;
    if (!validGeometry(geo) || data.crs || geo.crs) throw new Error();
    finishDrawing();
    promptField(geo,(typeof data.properties?.name==="string" && data.properties.name) || file.name.replace(/\.[^.]+$/,""),
      [...$("new-crop").options].some(o=>o.value===data.properties?.crop) ? data.properties.crop : "apple");
  } catch { setStatus("map-error","invalidGeo"); }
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
  const id = current, geo = selected().geometry, originProfile=profile, originField=selected();
  const tileState=tileSettings(geo);
  if ($("scan").disabled || tileState.loading) return;
  if (tileState.ids && !tileState.ids.size) {setScanMessage("tile_selection");return;}
  const revision=tileState.revision;
  $("scan").disabled = true;
  $("tile-run").disabled=true;
  $("field-report").setAttribute("aria-busy","true");
  setScanMessage("scanLoading");
  try {
    const days=Number($("days").value);
    const end=utcDay(Date.now()), start=utcDay(Date.parse(end)-(days-1)*dayMS);
    const report = await post("/api/scan",{geometry:geo,days,tileMeters:tileState.size,
      tileIds:tileState.ids ? [...tileState.ids] : null});
    validateReport(report);
    report.start=start;
    report.end=end;
    const fieldNow = id === "demo" ? sample : fields.get(id);
    if (fieldNow?.geometry !== geo || tileState.revision!==revision) return;
    const inPeriod=p=>p.date>=start && p.date<=end;
    report.history=report.history.filter(inPeriod);
    for(const zone of report.zones)zone.history=zone.history.filter(inPeriod);
    report.weatherState="weatherLoading";
    reports.set(id,report);
    const weatherRegion=tileState.ids ? {type:"GeometryCollection",geometries:report.zones.map(z=>z.geometry)} : geo;
    fetchDailyWeather(weatherRegion,start,end).then(rows=>{
      report.weather=rows;
      report.weatherState=rows.some(row=>row.temp!==null || row.rain!==null)?"":"weatherFail";
    }).catch(()=>{report.weatherState="weatherFail";}).finally(()=>{
      if(current===id && reports.get(id)===report) drawChart(visibleScenes(report));
      void archiveRisk(originField,report,geo,id,originProfile);
    });
    if (id === current) {
      setScanMessage(report.history.length ? "scanDone" : report.zones.some(z=>z.history.length) ? "tilePartial" : "empty",report.history.length
        ? ` · ${report.scenesChecked}${report.failedScenes ? ` · ${t("partial")} ${report.failedScenes}` : ""}` : "");
      render();
    }
  } catch (error) {
    if (id === current && selected().geometry===geo && tileState.revision===revision) setScanMessage(error.message);
  } finally { $("scan").disabled = false; $("field-report").removeAttribute("aria-busy"); renderTiles(selected(),reports.get(current)); }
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
  if (chosen.size > 32*1024*1024) { setStatus("photo-status","sourceLimit"); return; }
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
    const response = await fetch(backendPath("/api/examples/" + name),{signal:AbortSignal.timeout(45000)});
    if (!response.ok) throw new Error("example_unavailable");
    const blob = await response.blob();
    if (current !== fieldId) return;
    $("crop").value = name.split("-")[0];
    $("part").value = "leaf";
    choosePhoto(new File([blob],name + ".jpg",{type:"image/jpeg"}));
    await $("diagnose").onclick();
  } catch { setStatus("photo-status","example_unavailable"); }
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

  try {
    const result = config.photoModel === false ? {status:"model_unconfigured",matches:[]}
      : await diagnoseUpload(context,isSame);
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
  if (!value && !result && !$("review-outcome").value) { setStatus("photo-status","noteRequired"); return; }
  const date=new Date().toISOString();
  const id=current==="demo"?crypto.randomUUID():current;
  const reviewOutcome=$("review-outcome").value;
  if(reviewOutcome && !notePoint){setStatus("photo-status","reviewNeedsGPS");return;}
  const note={reviewOutcome:reviewOutcome||undefined,id:crypto.randomUUID(),date,crop,part,value,point:notePoint,zone:null,matches:result?.matches||[],resultStatus:result?.status,confidence:result?.confidence,synced:false};
  const previous=fields.get(id);
  fields.set(id,{...field,id,name:fieldName(field),notes:[...(field.notes||[]),note],updatedAt:date});
  const before=current;
  current=id;
  if (!persist()) {
    if(previous)fields.set(id,previous);else fields.delete(id);
    current=before;setStatus("photo-status","localError");return;
  }
  if(before==="demo" && reports.has(before))reports.set(id,reports.get(before));
  $("note").value="";
  $("review-outcome").value="";
  clearPhoto();render();
  setStatus("photo-status","localSaved");
};
$("journal-sync").onclick=()=>{
  renderAccount();
  $("account-dialog").showModal();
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
  catch (error) { renderAccount(t(error.message)); }
  finally { $("sync").disabled = $("logout").disabled = false; }
};
$("logout").onclick = () => { session = null; $("include-guest").checked=false; switchProfile(localProfile); renderAccount(); };

bindTileControls();
bindAI();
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
      localProfile="telegram-" + identity.id;
      switchProfile(localProfile);
      $("account").hidden = false;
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
