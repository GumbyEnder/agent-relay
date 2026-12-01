import assert from 'node:assert/strict';
import { assetResponsePolicy } from '../src/lib/buzzy/assetPolicy';
for (const type of ['text/html','image/svg+xml','application/xml','text/javascript','application/octet-stream']) assert.deepEqual(assetResponsePolicy(type),{disposition:'attachment',sandbox:true,nosniff:true});
for (const type of ['image/png','audio/mpeg','video/mp4','application/pdf','text/plain; charset=utf-8','model/gltf+json']) assert.deepEqual(assetResponsePolicy(type),{disposition:'inline',sandbox:false,nosniff:true});
