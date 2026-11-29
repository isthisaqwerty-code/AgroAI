const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {runInNewContext} = require("node:vm");
const test = require("node:test");
const assert = require("node:assert/strict");

const source = readFileSync(join(__dirname,"../static/geometry.js"),"utf8");
const {validGeometry,canExtend,hectares} = runInNewContext(source+";({validGeometry,canExtend,hectares})");
const polygon=(...coordinates)=>({type:"Polygon",coordinates});
const square=(x,y,side)=>[[x,y],[x+side,y],[x+side,y+side],[x,y+side],[x,y]];
test("invalid import never becomes a field",()=>{
  for(const g of [null,polygon(),polygon([[0,0],[2,3],[3,0],[0,2],[0,0]]),polygon([[0,0],[1,0],[1,1],[0,1]]),
    polygon(square(0,0,5),square(5,2,1)),polygon(square(0,0,5),square(6,2,1)),polygon(square(0,0,5),square(1,1,3),square(2,2,.5))])
    assert.equal(validGeometry(g),false);
});
test("incremental drawing rejects crossing, repeated and reversed edges",()=>{
  const vertices=[[0,0],[2,0],[2,2]];
  for(const point of [[1,-1],[2,2],[2,1],[0,0]])assert.equal(canExtend(vertices,point),false);
  assert.equal(canExtend(vertices,[0,2]),true);
});
test("holes subtract spherical area regardless of winding",()=>{
  const shell=square(69,41,.01), hole=square(69.002,41.002,.004);
  const field=polygon(shell,hole.reverse());
  assert.ok(validGeometry(field));
  assert.ok(Math.abs(hectares(field)-(hectares(polygon(shell))-hectares(polygon(hole))))<1e-8);
  assert.ok(hectares(polygon(shell))>90 && hectares(polygon(shell))<95);
});
