"use strict";
const tileStates=new WeakMap();
function tileSettings(geo){
  if(!tileStates.has(geo))tileStates.set(geo,{size:0,grid:null,ids:null,focus:"",revision:0,loading:false,error:""});
  return tileStates.get(geo);
}
function edgeText(metres){
  return new Intl.NumberFormat(language,{style:"unit",unit:metres>=1000?"kilometer":"meter",unitDisplay:"short"})
    .format(metres>=1000?metres/1000:metres);
}
async function loadTiles(size){
  const field=selected(), state=tileSettings(field.geometry);
  if(state.loading)return;
  const id=current;
  state.loading=true;state.error="";renderTiles(field,reports.get(id));
  try{
    const grid=await post("/api/tiles",{geometry:field.geometry,tileMeters:size});
    if(!Array.isArray(grid.tiles)||!grid.tiles.length||grid.tileCount!==grid.tiles.length||
       !Array.isArray(grid.availableSizes)||!Number.isFinite(grid.tileMeters))throw new Error("invalidReply");
    if(size!==state.size){
      state.ids=null;state.focus="";state.revision++;
      if(current===id && selected().geometry===field.geometry){reports.delete(id);scanMessage=null;}
    }
    state.grid=grid;state.size=size;
  }catch(error){state.error=error.message;}
  finally{
    state.loading=false;
    if(current===id && selected().geometry===field.geometry) render();
  }
}
function renderTiles(field, report){
  const state=tileSettings(field.geometry), grid=state.grid, open=$("tile-tools").open;
  if(open && !grid && !state.loading && !state.error){
    void loadTiles(state.size);return;
  }
  const size=$("tile-size");
  size.replaceChildren(new Option(t("tileAuto"),"0"),...(grid?.availableSizes||[]).map(m=>new Option(edgeText(m),m)));
  size.value=state.size;size.disabled=state.loading||!grid;
  const count=grid?.tileCount||0;
  text("tile-state",state.loading?t("tilesLoading"):state.error?t(state.error):
    grid?t("tilesSelected")+" "+(state.ids?.size??count)+" / "+count+" · "+edgeText(grid.tileMeters):"");
  if(report && !state.loading && !state.error){
    const observed=report.zones.filter(zone=>zone.history.length).length;
    $("tile-state").textContent+=" · "+t("tilesObserved")+" "+observed+" / "+report.zones.length;
  }
  $("tile-retry").hidden=!state.error;
  $("tile-actions").hidden=!grid;
  if(!grid)return;
  $("tile-scope").value=state.ids?"some":"all";
  const focus=$("tile-focus");
  if(!state.focus)state.focus=grid.tiles[0].id;
  focus.replaceChildren(...grid.tiles.map(z=>new Option(z.id,z.id)));focus.value=state.focus;
  const zone=grid.tiles.find(z=>z.id===state.focus);
  const latest=report?.zones.find(z=>z.id===state.focus)?.history.at(-1);
  text("tile-readout",zone?zone.id+" · "+new Intl.NumberFormat(language,{maximumFractionDigits:2}).format(zone.areaHa)+" "+t("ha")+
    (latest?" · "+latest.date+" · NDVI "+latest.ndvi.toFixed(2)+" · NDMI "+latest.ndmi.toFixed(2):
      report?.zones.some(z=>z.id===zone.id)?" · "+t("tileNoData"):""):"");
  $("tile-toggle").hidden=!state.ids;
  text("tile-toggle",t(state.ids?.has(state.focus)?"tileRemove":"tileAdd"));
  $("tile-run").disabled=$("scan").disabled||state.loading||state.ids?.size===0;
  $("tile-csv").hidden=!report?.zones.some(z=>z.history.length);
}
function drawAnalysisTiles(field,report){
  const state=tileSettings(field.geometry);
  const editing=$("tile-tools").open && state.grid && !drawing;
  const zones=editing?state.grid.tiles:report?.zones||[];
  const observed=new Map((report?.zones||[]).map(z=>[z.id,z]));
  for(const zone of zones){
    const active=!state.ids||state.ids.has(zone.id), focused=editing&&zone.id===state.focus;
    const measured=observed.get(zone.id);
    const color=!active || (measured && !measured.history.length)?"#9ba6a6":zone.id===report?.alert?.zone?"#ffbe5a":"#c0da89";
    const layer=L.geoJSON(zone.geometry,{interactive:!drawing,bubblingMouseEvents:true,style:{
      color:focused?"#fff":color,weight:focused?3:1,fillColor:color,fillOpacity:active ? .33 : .07
    }}).bindTooltip(node("span",zone.id)).addTo(overlays);
    layer.on("click",()=>{
      if(drawing)return;
      state.focus=zone.id;
      $("tile-tools").open=true;
      if(state.ids && editing) toggleFocusedTile();
      else render();
    });
  }
}
function changeSelection(state){
  state.revision++;
  reports.delete(current);scanMessage=null;render();
}
function toggleFocusedTile(){
  const state=tileSettings(selected().geometry);
  if(!state.ids || !state.focus)return;
  if(state.ids.has(state.focus))state.ids.delete(state.focus);
  else state.ids.add(state.focus);
  changeSelection(state);
}
function exportTiles(){
  const report=reports.get(current);
  if(!report)return;
  const lines=["tile_id,tile_edge_m,area_ha,date,ndvi,ndmi,valid_pixels,coverage,grid_step_m"];
  for(const z of report.zones)for(const p of z.history)
    lines.push([z.id,report.tileMeters,z.areaHa,p.date,p.ndvi,p.ndmi,p.validPixels,p.coverage,report.resolution].join(","));
  const url=URL.createObjectURL(new Blob([lines.join("\r\n")],{type:"text/csv;charset=utf-8"}));
  const a=document.createElement("a");a.href=url;a.download="agroai-tiles.csv";a.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
}
function bindTileControls(){
  $("tile-tools").ontoggle=()=>render();
  $("tile-size").onchange=e=>loadTiles(Number(e.target.value));
  $("tile-retry").onclick=()=>loadTiles(Number($("tile-size").value));
  $("tile-scope").onchange=e=>{
    const state=tileSettings(selected().geometry);
    state.ids=e.target.value==="all"?null:new Set([state.focus]);
    changeSelection(state);
  };
  $("tile-focus").onchange=e=>{
    const state=tileSettings(selected().geometry);
    state.focus=e.target.value;render();
  };
  $("tile-toggle").onclick=toggleFocusedTile;
  $("tile-run").onclick=()=>{$("field-report").open=true;$("scan").click();$("scan-status").scrollIntoView({block:"center"});};
  $("tile-csv").onclick=exportTiles;
}
