import assert from 'node:assert/strict';
import { renderDocument } from '../src/lib/buzzy/artifact';
(async () => {
 const sections = Array.from({length:26}, (_,i) => ({heading:`H${i}`,paragraphs:['text']}));
 assert.equal((await renderDocument({title:'test',sections})).ok, false);
 assert.equal((await renderDocument({title:'test',sections}, {whole:true})).ok, true);
})();
