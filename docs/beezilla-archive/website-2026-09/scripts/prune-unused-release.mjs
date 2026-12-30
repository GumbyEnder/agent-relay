import {existsSync,unlinkSync} from 'node:fs';
// Keep unused originals in source custody; exclude only their built deployment copies.
const unused = [
 'brand/hive/lemonade-human.png',
 'brand/hive/lemonade-ai.png',
 'brand/website/lower-reference.png',
 'brand/revision5/chosen-character-sheet-bqSZf3r.png',
 'brand/hive-revision-4-corrections/fold-02-reordered.png',
 'audio/domination-theme-ageless.ogg',
 'brand/chosen-character-transparent.png',
];
for(const name of unused){const file=`dist/client/${name}`;if(existsSync(file))unlinkSync(file);}
console.log(`Omitted ${unused.length} unused deployment copies; original assets retained.`);
