"use strict";
const views = {plots:[".workspace","#field-report"],scout:["#scout"],journal:["#journal"],profile:["#profile"]};
let fittedField;
function route() {
  const hash = location.hash.slice(1);
  const view = Object.hasOwn(views,hash) ? hash : "plots";
  for (const [key, selectors] of Object.entries(views)) {
    for (const selector of selectors) document.querySelector(selector).hidden = key !== view;
  }
  $("add").hidden = view !== "plots";
  document.querySelector(".lower").hidden = !["plots","scout"].includes(view);
  document.querySelector(".page-head h1").dataset.i = {plots:"fieldsTab",scout:"photoTab",journal:"journal",profile:"profile"}[view];
  const heading = document.querySelector(".page-head h1");
  heading.textContent=t(heading.dataset.i);
  for (const link of document.querySelectorAll(".screens a,.profile-link")) {
    if (link.hash === "#" + view) link.setAttribute("aria-current","page");
    else link.removeAttribute("aria-current");
  }
  if (view === "plots") requestAnimationFrame(()=>{
    map.invalidateSize();
    if (fittedField !== current) {
      drawMap(selected(), reports.get(current), true);
      fittedField = current;
    }
  });
  else finishDrawing();
  window.scrollTo(0,0);
}
window.addEventListener("hashchange",route);
route();
$("walk").onclick=()=>{
  if (!drawing || gpsWatch !== null) return;
  if (!navigator.geolocation) {setStatus("drawtext","gpsError");return;}
  const target=drawing;
  gpsWatch=navigator.geolocation.watchPosition(({coords})=>{
    if(drawing!==target) return;
    if(coords.accuracy>15){setStatus("drawtext","gpsWeak");return;}
    const point=L.latLng(coords.latitude,coords.longitude);
    const last=drawing.points.at(-1);
    if(drawing.points.length<1499 && (!last || point.distanceTo(last)>=5)) drawing.points.push(point);
    map.panTo(point);updateDrawing();setStatus("drawtext","walking"," · "+drawing.points.length);
  },()=>{if(drawing===target){navigator.geolocation.clearWatch(gpsWatch);gpsWatch=null;setStatus("drawtext","gpsError");}}, {enableHighAccuracy:true,timeout:20000});
  setStatus("drawtext","walking");
};
function inRing(x,y,ring){
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [a,b]=ring[i], [c,d]=ring[j];
    if((b>y)!==(d>y) && x<(c-a)*(y-b)/(d-b)+a) inside=!inside;
  }
  return inside;
}
$("locate").onclick=()=>{
  const field=selected(), file=photoFile;
  if(!navigator.geolocation){setStatus("geo-status","gpsError");return;}
  navigator.geolocation.getCurrentPosition(({coords})=>{
    if(field!==selected()||file!==photoFile)return;
    const {longitude:lng,latitude:lat,accuracy}=coords;
    const [outer,...holes]=field.geometry.coordinates;
    if(accuracy>25 || !inRing(lng,lat,outer)||holes.some(r=>inRing(lng,lat,r))){
      notePoint=null;setStatus("geo-status",accuracy>25?"gpsWeak":"outside");return;
    }
    notePoint={lat,lng,accuracy};text("geo-status",lat.toFixed(5)+", "+lng.toFixed(5)+" · ±"+Math.ceil(accuracy)+" m");
  },()=>setStatus("geo-status","gpsError"),{enableHighAccuracy:true,timeout:15000});
};
$("forecast").onclick=async()=>{
  const field=selected(), center=L.geoJSON(field.geometry).getBounds().getCenter();
  $("forecast").disabled=true;text("weather-out","…");
  try{
    const q=new URLSearchParams({latitude:center.lat.toFixed(3),longitude:center.lng.toFixed(3),forecast_hours:24,hourly:"temperature_2m,dew_point_2m,precipitation,wind_speed_10m"});
    const response=await fetch("https://api.open-meteo.com/v1/forecast?"+q,{signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw Error();
    const {hourly:h}=await response.json();
    for(const key of ["temperature_2m","dew_point_2m","precipitation","wind_speed_10m"])if(h[key].length!==24||!h[key].every(Number.isFinite))throw Error();
    const rain=h.precipitation.reduce((a,b)=>a+b,0),wind=Math.max(...h.wind_speed_10m);
    const wet=h.temperature_2m.some((v,i)=>v-h.dew_point_2m[i]<=2);
    if(field===selected())text("weather-out",h.temperature_2m[0]+" °C · "+t("dew")+" "+h.dew_point_2m[0]+" °C · "+t("rain")+" "+rain.toFixed(1)+" mm · "+t("wind")+" "+wind+" km/h. "+(rain>0||wind>=20?t("ops")+" ":"")+(wet?t("wet"):""));
  }catch{if(field===selected())setStatus("weather-out","weatherFail");}
  finally{$("forecast").disabled=false;}
};

const welcome = $("welcome");
if (language === "uz") {
  text("welcome-copy","Maydonni sun’iy yo‘ldosh orqali kuzating yoki barg suratini tekshiring.");
  text("welcome-enter","Maydonlarni ochish");
}
if (!location.hash && !tg?.initData && !readLocal("agroai.welcomeSeen",false)) {
  welcome.showModal();
  welcome.addEventListener("close",()=>{try{localStorage.setItem("agroai.welcomeSeen","true");}catch{}},{once:true});
}
