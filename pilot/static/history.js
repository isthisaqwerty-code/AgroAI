"use strict";

const dayMS=86400000;
const utcDay = ms => new Date(ms).toISOString().slice(0,10);
async function fetchDailyWeather(geometry,start,end) {
  const center=L.geoJSON(geometry).getBounds().getCenter();
  const params=new URLSearchParams({
    latitude:center.lat.toFixed(4),longitude:center.lng.toFixed(4),timezone:"GMT",
    start_date:start,end_date:end,daily:"temperature_2m_mean,precipitation_sum"
  });
  const response=await fetch("https://historical-forecast-api.open-meteo.com/v1/forecast?"+params,{signal:AbortSignal.timeout(30000)});
  if (!response.ok) throw new Error("weatherFail");
  const {daily}=await response.json();
  const validSeries = a => Array.isArray(a) && a.length===daily.time.length && a.every(n=>n===null||Number.isFinite(n));
  if (!Array.isArray(daily?.time) || !validSeries(daily.temperature_2m_mean) ||
      !validSeries(daily.precipitation_sum)) throw new Error("invalidReply");
  return daily.time.map((date,i)=>{
    if (typeof date!=="string" || date!==utcDay(Date.parse(start)+i*dayMS) || date>end) throw new Error("invalidReply");
    return {date,temp:daily.temperature_2m_mean[i],rain:daily.precipitation_sum[i]};
  });
}

function renderTimeline(report,history) {
  const chart=$("chart");
  chart.replaceChildren();
  text("history-status",report?.weatherState ? t(report.weatherState) : "");
  if(!report){chart.append(node("p",t("noScan")));return;}
  if(!history.length) chart.append(node("p",t("empty")));
  if(!history.length && !report.weather?.length) return;
  const start=Date.parse(report.start), end=Date.parse(report.end), days=Math.round((end-start)/dayMS)+1;
  const dates=Array.from({length:days},(_,i)=>utcDay(start+i*dayMS));
  const weather=new Map((report.weather||[]).map(r=>[r.date,r]));
  const scenes=new Map(history.map(r=>[r.date,r]));
  const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("viewBox","0 0 680 280");
  svg.setAttribute("aria-hidden","true");
  const left=65,right=664,width=right-left;
  const x=i=>left+i*width/(days-1);
  function add(tag,attrs,txt=""){
    const e=document.createElementNS(svg.namespaceURI,tag);
    for(const [k,v] of Object.entries(attrs))e.setAttribute(k,v);
    e.textContent=txt;svg.append(e);return e;
  }
  function line(points,color){
    if(points.length) add("polyline",{points:points.join(" "),stroke:color,"stroke-width":2,fill:"none"});
  }
  const temps=[...weather.values()].map(r=>r.temp).filter(Number.isFinite);
  const rainMax=Math.max(1,...[...weather.values()].map(r=>r.rain??0));
  const lo=Math.floor(Math.min(...temps,0)/5)*5,hi=Math.max(lo+5,Math.ceil(Math.max(...temps,0)/5)*5);
  const bands=[[0,-1,1],[90,lo,hi],[180,0,Math.ceil(rainMax)]];
  function y(b,n){const [top,min,max]=bands[b];return top+66-(n-min)/(max-min)*52;}
  for(const [i,[,min,max]] of bands.entries()){
    const unit=["","°C","mm"][i];
    for(const v of [min,max]){
      add("line",{x1:left,x2:right,y1:y(i,v),y2:y(i,v),stroke:"#d7e1d8"});
      add("text",{x:left-6,y:y(i,v)+4,"text-anchor":"end","font-size":12},v+" "+unit);
    }
  }
  for(const [k,color] of [["ndvi","#38754d"],["ndmi","#a97235"]]){
    const points=[];
    for(const r of history){
      const cx=x(Math.round((Date.parse(r.date)-start)/dayMS)),cy=y(0,r[k]);
      points.push(cx+","+cy);add("circle",{cx,cy,r:3,fill:color});
    }
    line(points,color);
  }
  let points=[];
  for(const [i,date] of dates.entries()){
    const w=weather.get(date);
    if(Number.isFinite(w?.temp))points.push(x(i)+","+y(1,w.temp));
    else {line(points,"#b84941");points=[];}
    if(w?.rain>0)add("line",{x1:x(i),x2:x(i),y1:y(2,0),y2:y(2,w.rain),stroke:"#347999","stroke-width":Math.max(1,width/days*.75)});
  }
  line(points,"#b84941");
  add("text",{x:left,y:273,"font-size":13},report.start);
  add("text",{x:right,y:273,"font-size":13,"text-anchor":"end"},report.end);
  const cursor=add("line",{y1:8,y2:247,stroke:"#405749","stroke-dasharray":"3 4"});
  const input=node("input");input.type="range";input.min=0;input.max=days-1;
  input.setAttribute("aria-label",t("sceneDate"));
  const tooltip=node("output","","history-readout");
  function select(i){
    i=Math.max(0,Math.min(days-1,i));
    const date=dates[i],w=weather.get(date),s=scenes.get(date);
    input.value=i;cursor.setAttribute("x1",x(i));cursor.setAttribute("x2",x(i));
    tooltip.textContent=[date,"NDVI "+(s?.ndvi.toFixed(2)??"—"),"NDMI "+(s?.ndmi.toFixed(2)??"—"),
      t("airTemp")+" "+(w?.temp??"—")+" °C",t("rain")+" "+(w?.rain??"—")+" "+t("mm")].join(" · ");
    input.setAttribute("aria-valuetext",tooltip.textContent);
  }
  svg.onpointermove=svg.onpointerdown=e=>{
    const matrix=svg.getScreenCTM();
    if(matrix)select(Math.round((new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse()).x-left)/width*(days-1)));
  };
  input.oninput=()=>select(Number(input.value));
  chart.append(svg,input,tooltip);select(days-1);
}
