"use strict";
let sensorResult;
function validMeasurements(rows) {
  return rows===undefined || (Array.isArray(rows) && rows.length<=8 && rows.every(m=>m && typeof m.id==="string" && Number.isFinite(Date.parse(m.asOf)) && Array.isArray(m.zones) && m.zones.length<=625 && m.zones.every(z=>z && typeof z.id==="string" && Array.isArray(z.features) && z.features.length===9 && z.features.slice(0,8).every(v=>v===null||Number.isFinite(v)) && typeof z.features[8]==="string")));
}
function drawDetections(result) {
  const image=$("photo-preview"), canvas=$("detection-preview");
  canvas.hidden=true;
  if(!result?.detections?.length || !image.naturalWidth)return;
  const valid=result.detections.every(d=>Array.isArray(d.box)&&d.box.length===4&&d.box.every(v=>Number.isFinite(v)&&v>=0&&v<=1));
  if(!valid)return;
  canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
  const ctx=canvas.getContext("2d");
  ctx.drawImage(image,0,0);
  ctx.lineWidth=Math.max(2,canvas.width/250);
  ctx.font=Math.max(13,canvas.width/45)+"px sans-serif";
  for(const detection of result.detections) {
    const [x1,y1,x2,y2]=detection.box;
    const x=x1*canvas.width, y=y1*canvas.height;
    const label=symptomName(detection.label)+" "+Math.round(detection.confidence*100)+"%";
    ctx.strokeStyle="#d5ff7d";ctx.strokeRect(x,y,(x2-x1)*canvas.width,(y2-y1)*canvas.height);
    const textWidth=Math.min(canvas.width,ctx.measureText(label).width+12), textHeight=Math.max(20,canvas.width/35);
    const textX=Math.min(x,canvas.width-textWidth), textY=Math.max(textHeight,y);
    ctx.fillStyle="#183d25";ctx.fillRect(textX,textY-textHeight,textWidth,textHeight);
    ctx.fillStyle="white";ctx.fillText(label,textX+5,textY-5,canvas.width-10);
  }
  image.hidden=true;canvas.hidden=false;
  canvas.setAttribute("aria-label",t("detectionImage"));
}
function renderSensor() {
  const out=$("sensor-output");out.replaceChildren();
  if(!sensorResult)return;
  out.append(node("p",t(sensorResult.stale?"sensorOld":"sensorCurrent")+" "+new Date(sensorResult.lastObservation).toLocaleString(language)));
  const table=node("table"), head=node("tr");
  [t("sensorTime"),"P10",t("sensorMedian"),"P90"].forEach(v=>head.append(node("th",v)));
  table.append(head);
  for(const row of sensorResult.forecast) {
    const tr=node("tr");
    tr.append(node("td",new Date(row.time).toLocaleString(language)));
    for(const key of ["p10","p50","p90"])tr.append(node("td",new Intl.NumberFormat(language,{maximumFractionDigits:2}).format(row[key])));
    table.append(tr);
  }
  out.append(table,node("p",t("sensorInterval")+" · "+t("sensorUnit_"+sensorResult.units)));
  const details=node("details");details.append(node("summary",t("technology")),node("p",sensorResult.model));
  out.append(details);
}
function renderRisk(report) {
  const out=$("risk-output");out.replaceChildren();
  const risk=report?.risk;
  if(!risk){out.append(node("p",t("riskAfterScan")));return;}
  if(risk.status!=="ready"){out.append(node("p",t("risk_"+risk.status)));return;}
  const list=node("ol");
  for(const row of risk.scores.slice(0,5))list.append(node("li",row.tileId+" · "+Math.round(row.probability*100)+"%"));
  out.append(node("p",t("riskHorizon")),list);
}
async function archiveRisk(field,report,geometry,id,owner) {
  try {
    const risk=await post("/api/risk",{zones:report.zones.map(z=>({id:z.id,history:z.history.map(({date,ndvi,ndmi,coverage})=>({date,ndvi,ndmi,coverage}))})),crop:field.crop,weather:report.weather||[]});
    report.risk=risk;
    if(id!=="demo" && profile===owner && fields.get(id)?.geometry===geometry) {
      const zones=report.zones.filter(z=>risk.features[z.id]).map(z=>({
        id:z.id,geometry:z.geometry,features:risk.features[z.id],
        ruleScore:report.alert?.zone===z.id?report.alert.drop:0
      }));
      if(zones.length) {
        const saved=fields.get(id);
        const snapshot={id:crypto.randomUUID(),asOf:risk.asOf,geometry, tileMeters:report.tileMeters,zones};
        saved.measurements=[...(saved.measurements||[]),snapshot].slice(-8);
        saved.updatedAt=new Date().toISOString();
        persist();
      }
    }
  } catch { report.risk={status:"unavailable"}; }
  if(current===id && reports.get(id)===report)renderRisk(report);
}
function bindAI() {
  $("photo-preview").addEventListener("load",()=>drawDetections(photoResult));
  $("sensor-target").onchange=()=>{
    if($("sensor-target").value==="Humidity" && $("sensor-units").value==="raw")$("sensor-units").value="percent";
  };
  $("sensor-run").onclick=async()=>{
    const file=$("sensor-file").files[0];
    if(!file){setStatus("sensor-status","sensor_file");return;}
    if(file.size>2*1024*1024){setStatus("sensor-status","sensor_limit");return;}
    $("sensor-run").disabled=true;setStatus("sensor-status","sensorLoading");
    sensorResult=null;renderSensor();
    try {
      const body=new FormData();body.append("file",file);
      const q=new URLSearchParams({target:$("sensor-target").value,units:$("sensor-units").value});
      const result=await api("/api/sensor/forecast?"+q,{method:"POST",body});
      if(!Array.isArray(result.forecast)||result.forecast.length!==6||!result.forecast.every(r=>Number.isFinite(Date.parse(r.time))&&["p10","p50","p90"].every(k=>Number.isFinite(r[k]))))throw new Error("invalidReply");
      sensorResult=result;setStatus("sensor-status","");renderSensor();
    }catch(error){setStatus("sensor-status",error.message);}
    finally{$("sensor-run").disabled=false;}
  };
  $("training-export").onclick=()=>{
    const url=URL.createObjectURL(new Blob([JSON.stringify({schemaVersion:1,fields:[...fields.values()]})],{type:"application/json"}));
    const link=node("a");link.href=url;link.download="agroai-inspections.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
  };
}
