// BZ-1223-VB6: the existing audio-only edit path, with every provider and asset write replaced by a harmless fixture.
// Run on Node 24: node --test scripts/test-vb6-cast-rerecord.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const jobSource = readFileSync(new URL('../src/lib/buzzy/videoBookJob.ts', import.meta.url), 'utf8');
const turnSource = readFileSync(new URL('../src/lib/buzzy/videoBookTurn.ts', import.meta.url), 'utf8');
const bookSource = readFileSync(new URL('../src/lib/buzzy/videoBook.ts', import.meta.url), 'utf8');
function section(source, start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  return source.slice(a, b);
}
function factory(source, values, result) {
  return Function(...Object.keys(values), stripTypeScriptTypes(source.replace(/^export\s+(?=(?:async\s+)?function)/gm, '')) + '\nreturn ' + result)(...Object.values(values));
}
const music = factory(section(bookSource, 'export const DEFAULT_BOOK_MUSIC =', 'export function questionsText(').replace(/^export\s+/gm, ''), {}, '{explicitBookMusic,bookMusicWorld}');
const jobFunctions = section(jobSource, 'const FOLD_SYSTEM =', 'async function resizeScenes(') +
  '\n' + section(jobSource, 'async function sceneStep(', 'async function pictureShot(') +
  '\n' + section(jobSource, 'async function beginBookStage(', 'function log(');
const wrongFold = { cast: [{ id: 'ruth', redo: true }], scenes: [{ n: 5, redo: true }], say: 'Recorded Ruth again in scenes 4 and 5' };
function fixture(name = 'Ruth', id = 'ruth', note = `record ${name}'s lines again in scenes 4 and 5`, model = wrongFold) {
  const voice = (assetId) => ({ assetId, url: '/fixture/' + assetId, seconds: 1, transcript: 'old' });
  const cast = [
    { id, name, voice: 'marin', speaks: true, gender: 'female', kind: 'person', look: '', head: '', sheet: { ...voice(900), version: 1 } },
    { id: 'friend', name: 'Friend', voice: 'echo', speaks: true, gender: 'male', kind: 'person', look: '', head: '', sheet: { ...voice(901), version: 1 } },
  ];
  const scenes = [1, 2, 3, 4, 5].map(n => ({
    n, id: 's'+n, title: 'Scene '+n, summary: 'Keep this', emotion: '', state: 'done', cast: [id,'friend'],
    beats: [
      { id: 'a'+n, who: id, say: name+' first '+n, voice: voice(n*10+1), picture:'Keep', cast:[id], focus:'' },
      { id: 'b'+n, who: 'friend', say:'Friend '+n, voice:voice(n*10+2), picture:'Keep', cast:['friend'], focus:'' },
      ...(n === 4 ? [{ id:'mixed4', who:id, speakers:[id,'friend'], say:'Together', voice:{...voice(43), spokenBy:[id,'friend']}, picture:'Keep', cast:[id,'friend'], focus:'' }] : []),
      ...(n === 5 ? [{ id:'c5', who:id, say:name+' second '+n, voice:voice(53), picture:'Keep', cast:[id], focus:'' }] : []),
    ],
    shots:[{ picture: voice(n*100), cast:[id,'friend'], beats:['a'+n,'b'+n] }], music: voice(n*200),
  }));
  const row = { id:'fixture-book', stage:'finish', data:{
    cast, scenes, narratorVoice:'alloy', inbox:[{at:'2026-12-23T00:00:00Z',words:note}], questions:[], log:[],
    pillars:{feel:'calm',rules:[]}, brief:{source:{kind:'original'},minutes:5,format:'videobook',audience:'anyone'},
  }};
  let thinkCalls = 0, badKeep = false, counter = 1000;
  const takes = [], saved = [];
  const sql = async (parts, ...values) => {
    assert.match(parts.join('?'), /^UPDATE buzzy_video_books SET stage = \? WHERE id = \? AND status = 'running'$/);
    assert.equal(values.length,2);
    assert.equal(values[1],row.id);
    return [];
  };
  const deps = {
    ...music,
    think: async () => { thinkCalls++; return model; },
    log: (d,text) => d.log.push({text}), isNarratorAlias: x => /narrator/i.test(String(x)),
    NARRATOR:'narrator', NEUTRAL_CROWD:'crowd', voiceList:()=>[{name:'alloy',gender:'any'},{name:'marin',gender:'female'},{name:'echo',gender:'male'}],
    resolveRoleVoice:()=>null, isDivineSpeaker:()=>false, beatSeconds:()=>1, priceTable:()=>({voicePerMinute:0.03}),
    canSpend:()=>true, budgetOf:()=>({left:100}), round2:n=>n, missingShare:()=>0,
    speak:async (_row,say,voice) => { takes.push({say,voice}); return {pcm:Buffer.alloc(48000),transcript:say}; },
    mixGroupPcm16: xs=>xs[0], wavFromPcm16: pcm=>pcm,
    keepFile: async (_sql,_row,_wav,name) => { if (badKeep) throw Error('fixture asset failure'); return {assetId:++counter,url:'/fixture/'+counter,name}; },
    mergeAndSave:async (_sql,row)=>{saved.push(structuredClone(row.data));},
    timeScenes:()=>{}, Hold:class extends Error {}, providerHold:()=>Error('voice held'),
    writeScene:()=>{throw Error('unexpected script write');}, pictureShot:()=>{throw Error('unexpected image');},
    shotsFromBeats:()=>{throw Error('unexpected shot replacement');}, sceneMusic:()=>{throw Error('unexpected music');},
  };
  return { row, takes, saved, sql, ...factory(jobFunctions,deps,'{foldInbox,sceneStep}'), failKeep:()=>{badKeep=true;}, thinkCalls:()=>thinkCalls };
}
const ids = row => row.data.scenes.map(s=>s.beats.map(b=>b.voice?.assetId ?? null));
const media = row => JSON.stringify({sheets:row.data.cast.map(c=>c.sheet), scenes:row.data.scenes.map(s=>({shots:s.shots,music:s.music,words:s.beats.map(b=>b.say)}))});
const logs = row => row.data.log.map(l=>l.text).join('\n');

test('exact two-scene character request queues only existing separate takes, not scene/visual resets',async()=>{
  const h=fixture(), before=media(h.row);
  await h.foldInbox(h.row);
  assert.deepEqual(ids(h.row),[[11,12],[21,22],[31,32],[null,42,43],[null,52,null]]);
  assert.equal(media(h.row),before);
  assert.equal(h.thinkCalls(),0,'the explicit person/scene selector is not lost to a model guess');
  assert.deepEqual(h.row.data.scenes.map(s=>s.state),['done','done','done','written','written']);
  assert.match(logs(h.row),/Queued Ruth.*scene 4 \(1 line\), scene 5 \(2 lines\)/);
  assert.match(logs(h.row),/left Ruth's shared recordings untouched in scene 4/);
  assert.doesNotMatch(logs(h.row),/Recorded Ruth again/);
});

test('the normal audio worker makes the three isolated takes once and reports only saved lines',async()=>{
  const h=fixture(), before=media(h.row);
  await h.foldInbox(h.row);
  const [four,five]=h.row.data.scenes.slice(3);
  await h.sceneStep(h.sql,h.row,four);
  assert.match(logs(h.row),/Recorded Ruth again in scene 4, line 1/);
  assert.doesNotMatch(logs(h.row),/Recorded Ruth again in scene 5/);
  for (let guard=0; four.state==='written' && guard<5; guard++) await h.sceneStep(h.sql,h.row,four);
  for (let guard=0; five.state==='written' && guard<5; guard++) await h.sceneStep(h.sql,h.row,five);
  assert.deepEqual(h.takes,[{say:'Ruth first 4',voice:'marin'},{say:'Ruth first 5',voice:'marin'},{say:'Ruth second 5',voice:'marin'}]);
  assert.deepEqual(ids(h.row),[[11,12],[21,22],[31,32],[1001,42,43],[1002,52,1003]]);
  assert.equal(media(h.row),before);
  assert.equal(h.row.data.scenes.every(s=>s.state==='done'),true);
  assert.equal(h.saved.length,3);
  assert.equal((logs(h.row).match(/Recorded Ruth again in scene/g)||[]).length,3);
  assert.ok(h.row.data.scenes.every(s=>s.beats.every(b=>!b.rerecordVoice)));
});

test('a provider/asset failure leaves the requested recording queued, never claims it was remade',async()=>{
  const h=fixture();
  await h.foldInbox(h.row);
  h.failKeep();
  await assert.rejects(h.sceneStep(h.sql,h.row,h.row.data.scenes[3]),/voice held/);
  assert.equal(h.row.data.scenes[3].beats[0].rerecordVoice,true);
  assert.equal(h.row.data.scenes[3].beats[0].voice,undefined);
  assert.equal(h.saved.length,0);
  assert.doesNotMatch(logs(h.row),/Recorded Ruth again/);
});

test('other books and a missing requested scene use the same actual selector and truthful log',async()=>{
  const h=fixture('Mira','mira',"Record Mira’s lines again in scenes 4 and 8");
  await h.foldInbox(h.row);
  assert.deepEqual(ids(h.row),[[11,12],[21,22],[31,32],[null,42,43],[51,52,53]]);
  assert.match(logs(h.row),/Queued Mira.*scene 4 \(1 line\)/);
  assert.match(logs(h.row),/no existing Mira recordings in scene 8/);
  assert.doesNotMatch(logs(h.row),/Recorded Mira again/);
});

test('nonliteral phrasing uses an explicit model voice selector without trusting its completion claim',async()=>{
  const h=fixture('Ruth','ruth',"I'd like the existing dialogue spoken by Ruth in scene 4 recorded again.",
    {cast:[{id:'ruth',rerecord:true,voiceScenes:[4]}],say:'Recorded both scenes'});
  await h.foldInbox(h.row);
  assert.equal(h.thinkCalls(),1);
  assert.deepEqual(ids(h.row),[[11,12],[21,22],[31,32],[null,42,43],[51,52,53]]);
  assert.match(logs(h.row),/Queued Ruth.*scene 4/);
  assert.doesNotMatch(logs(h.row),/Recorded both scenes/);
});

test('explicit plural scene edits route to the named conversation book even after the recent-book interval',async()=>{
  const row={status:'done',updated_at:'2026-12-01T00:00:00Z',title:'A story',data:{cast:[{name:'Ruth'}]}};
  const turn=section(turnSource,'const ABOUT_THE_BOOK =','/** Talk renders book replies');
  const {bookTurnKind}=factory(turn,{
    isBookControl:()=>false,budgetInWords:()=>null,resumeOnce:()=>{},videoBookAsk:()=>null,
    getSql:async()=>({}),bookInSession:async()=>row,bookOrClip:async()=>null,
  },'{bookTurnKind}');
  const result=await bookTurnKind({userId:'fixture',sessionId:'fixture',message:"record Ruth's lines again in scenes 4 and 5",clipAsked:false,now:Date.parse('2026-12-23T00:00:00Z')});
  assert.equal(result?.kind,'note');assert.equal(result?.row,row);
});

test('older persisted mixed recordings with spokenBy but no speakers stay together and uncharged', async () => {
  const h=fixture();
  const mixed=h.row.data.scenes[3].beats[2];
  delete mixed.speakers; // older audio retains only its stored roster of recorded voices
  assert.deepEqual(mixed.voice.spokenBy,['ruth','friend']);
  await h.foldInbox(h.row);
  assert.equal(mixed.voice?.assetId,43);
  assert.equal(mixed.rerecordVoice,undefined);
  assert.match(logs(h.row),/left Ruth's shared recordings untouched in scene 4/);
  const [four,five]=h.row.data.scenes.slice(3);
  for (let guard=0; four.state==='written' && guard<5; guard++) await h.sceneStep(h.sql,h.row,four);
  for (let guard=0; five.state==='written' && guard<5; guard++) await h.sceneStep(h.sql,h.row,five);
  assert.equal(h.takes.length,3,'only the three isolated Ruth lines were rerecorded');
  assert.equal(h.takes.some(x=>x.say==='Together'),false);
  assert.equal(mixed.voice?.assetId,43);
});
