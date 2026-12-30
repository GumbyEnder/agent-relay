import {readFileSync} from 'node:fs'; import assert from 'node:assert/strict'; import vm from 'node:vm';
const s=readFileSync('public/buzzy/talk.html','utf8');let starts=0;
const voice={turnSeq:7,cutTurn:-1,mic:true,armed:true,paused:false,replies:true};
const c={voice,dictFinishWindow(){},saveListenPref(){},stopListening(){},stopSpeaking(){},saveVoicePref(){},releaseMic(){},paintVoice(){},ensureAudio(){starts++;return null;},document:{getElementById(){return null;}}};
vm.createContext(c);vm.runInContext(s.slice(s.indexOf('    function endVoice()'),s.indexOf('    // ── Context meter')),c);vm.runInContext(s.slice(s.indexOf('    function playPcm('),s.indexOf('    function finishSpeaking()')),c);
c.endVoice(); assert.equal(c.playPcm('AA==',7),false);assert.equal(starts,0); c.playPcm('AA==',8);assert.equal(starts,1);console.log('PASS voice stop');
