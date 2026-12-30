import assert from 'node:assert/strict';
import { acceptedDocumentForExecution } from '../src/lib/buzzy/documents';
(async () => {
 const sql = async (parts: TemplateStringsArray, ...values: unknown[]) => {
   assert.match(parts.join('?'), /buzzy_document_versions/);
   assert.ok(values.includes('owner'));
   return [{accepted_version: 2, content:'accepted document'}];
 };
 const result = await acceptedDocumentForExecution(sql as never, 'owner','job');
 assert.deepEqual(result, {acceptedVersion:2, content:'accepted document'});
})();
