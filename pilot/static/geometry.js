"use strict";

function samePoint(a,b) { return a[0]===b[0] && a[1]===b[1]; }
function orientation(a,b,c) {
  const left=(b[0]-a[0])*(c[1]-a[1]), right=(b[1]-a[1])*(c[0]-a[0]);
  return Math.abs(left-right)<=4*Number.EPSILON*(Math.abs(left)+Math.abs(right)) ? 0 : Math.sign(left-right);
}
function onSegment(a,b,p) {
  return orientation(a,b,p)===0 && [0,1].every(i=>p[i]>=Math.min(a[i],b[i]) && p[i]<=Math.max(a[i],b[i]));
}
function intersects(a,b,c,d) {
  return (orientation(a,b,c)*orientation(a,b,d)<0 && orientation(c,d,a)*orientation(c,d,b)<0) ||
    onSegment(a,b,c)||onSegment(a,b,d)||onSegment(c,d,a)||onSegment(c,d,b);
}
function canExtend(points,next) {
  const n=points.length;
  if (!n) return true;
  const end=points[n-1];
  if (samePoint(end,next)) return false;
  if (n>=2 && (onSegment(points[n-2],end,next) || onSegment(end,next,points[n-2]))) return false;
  for (let i=1;i<n-1;i++) if (intersects(points[i-1],points[i],end,next)) return false;
  return true;
}
function inRing(x,y,ring) {
  let inside=false;
  for(let i=1;i<ring.length;i++){
    const [a,b]=ring[i-1], [c,d]=ring[i];
    if ((b>y)!==(d>y) && x<(c-a)*(y-b)/(d-b)+a) inside=!inside;
  }
  return inside;
}
function ringArea(ring) {
  const rad=Math.PI/180;
  let sum=0;
  for(let i=1;i<ring.length;i++) {
    const [x,y]=ring[i-1], [lon,lat]=ring[i];
    sum+=(lon-x)*rad*(Math.sin(lat*rad)+Math.sin(y*rad));
  }
  return Math.abs(sum)*6371008.8**2/2;
}
function hectares(geo) {
  return geo.coordinates.reduce((total,ring,i)=>total+(i===0?1:-1)*ringArea(ring),0)/10000;
}
function validGeometry(geo) {
  if (geo?.type!=="Polygon" || !Array.isArray(geo.coordinates) || !geo.coordinates.length) return false;
  const rings=geo.coordinates;
  let count=0;
  for(const [k,r] of rings.entries()) {
    if(!Array.isArray(r) || r.length<4 || (count+=r.length)>1500) return false;
    if(!r.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=180&&p[1]>=-70&&p[1]<=75)) return false;
    if(!samePoint(r[0],r.at(-1)) || ringArea(r)===0) return false;
    for(let i=1;i<r.length;i++){
      const a=r[i-1], b=r[i], c=r[i===r.length-1?1:i+1];
      if(samePoint(a,b)||onSegment(a,b,c)||onSegment(b,c,a)) return false;
      for(let j=i+2;j<r.length;j++){
        if(i===1&&j===r.length-1) continue;
        if(intersects(a,b,r[j-1],r[j])) return false;
      }
      for(let h=0;h<k;h++) for(let j=1;j<rings[h].length;j++){
        if(intersects(a,b,rings[h][j-1],rings[h][j])) return false;
      }
    }
    if(k && !inRing(...r[0],rings[0])) return false;
    for(let j=1;j<k;j++) if(inRing(...r[0],rings[j])||inRing(...rings[j][0],r)) return false;
  }
  return true;
}
