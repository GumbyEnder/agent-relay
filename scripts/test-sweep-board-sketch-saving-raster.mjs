import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const s = readFileSync('public/buzzy/sketch.html','utf8');
const load = s.slice(s.indexOf('function loadRaster('), s.indexOf('// Flatten the vector marks'));
const save = s.slice(s.indexOf('function flushSave()'), s.indexOf('function setSaved('));
assert.match(load, /rasterGeneration/);
assert.match(load, /rasterPending = !!url/);
assert.match(save, /if \(rasterPending\) \{ pendingSave = true; return; \}/);
assert.match(s, /if \(rasterPending &&.*stopImmediatePropagation/);
console.log('raster decode gates edits and saves');
import vm from 'node:vm';
const images=[]; let draws=[],posts=0;
function Image(){images.push(this)}
const ctx=vm.createContext({Image, doc:{w:2,h:2}, rasterCv:{width:2,height:2,getContext(){return {setTransform(){},clearRect(){},drawImage(im){draws.push(im)}}}}, ensureRaster(){},paint(){},setStatus(){},pendingSave:false,jobId:'job',boardState:'ready',document:{addEventListener(){}},flushSave(){posts++}});
const section=s.slice(s.indexOf('    var rasterPending ='),s.indexOf('    // Flatten the vector marks'));
vm.runInContext(section,ctx);ctx.loadRaster('one');ctx.loadRaster('two');
images[0].onload();assert.equal(draws.length,0);assert.equal(vm.runInContext('rasterPending',ctx),true);
ctx.pendingSave=true;images[1].onload();assert.equal(draws.length,1);assert.equal(draws[0],images[1]);assert.equal(posts,1);assert.equal(vm.runInContext('rasterPending',ctx),false);
console.log('stale raster load is ignored and pending save waits for latest pixels');
